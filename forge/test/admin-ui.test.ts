import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { waitFor } from "@testing-library/dom";
import {
  DEFAULT_SAMPLE_ID,
  MASS_V3_CORRECTIONS,
  OPTIONAL_SAMPLES,
  SAMPLES,
  SELECTABLE_SAMPLES,
} from "../../shared/sample-lab.ts";
import { exchangedLab } from "../src/amend.ts";
import { reportForCalibration } from "../src/core.ts";
import { parseSettings } from "../src/records.ts";
import { orderForCalculation, sampleRecords } from "../src/service.ts";

function enginePreview(
  exchange: [string, string] = [MASS_V3_CORRECTIONS[0][0], MASS_V3_CORRECTIONS[1][0]],
) {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  orderForCalculation(lab);
  const failure = sampleRecords(sample).find(
    (record) => record.kind === "calibration" && record.data.id === sample.failureId,
  );
  assert.ok(failure?.kind === "calibration");
  const report = reportForCalibration(lab, failure.data, "step");
  const sourceLab = { ...lab, calibrations: [...lab.calibrations, failure.data] };
  orderForCalculation(sourceLab);
  const correctedLab = exchangedLab(
    { lab: sourceLab, failures: [{ id: sample.failureId }], settings: { policy: "step" } },
    exchange,
  );
  return {
    sample: "mass-v3",
    measurements: lab.measurements.length,
    unit: lab.instruments.find((entry) => entry.id === report.failure.instrumentId)!.unit,
    report,
    correction: {
      exchange,
      report: reportForCalibration(correctedLab, failure.data, "step"),
    },
  };
}
const previewValue = enginePreview();
const SAMPLE_GENERATION = "7dc7dc3d-7ce1-42b4-9cb8-21a41cfea741";
const REPLACEMENT_GENERATION = "cc5560bd-1cca-4b4d-a68e-8476aed588c2";
const RESET_OPERATION = "1b197007-6525-4731-8c43-043b3d5624c4";
const passedReference = { name: "Reference arithmetic", ok: true, message: "71 of 71 reference rows match." };

const html = await readFile("static/index.html", "utf8");
const bundle = await build({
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

async function fixture(
  configured = true,
  loadError?: "SQL" | "Jira" | "types",
  saved: Record<string, unknown> = {},
  sample: {
    count: number;
    ready: boolean;
    optionalSetup?: boolean;
    id?: string;
    creating?: boolean;
    operation?: string;
    resetting?: boolean;
    resetRequired?: boolean;
    generation?: string;
    resetOperation?: string;
  } = {
    count: 16,
    ready: true,
    id: "mass-v2",
  },
  respond?: (name: string, payload?: unknown) => unknown | Promise<unknown>,
  bootstrapAgentSync?: "pending" | "ready" | "unverified",
  bootstrapExtra: Record<string, unknown> = {},
) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "http://localhost",
  });
  windows.push(dom);
  const delays: number[] = [];
  const setTimeout = dom.window.setTimeout.bind(dom.window);
  dom.window.setTimeout = (handler, timeout, ...args) => {
    // Teamwork Graph retry waits end before the probe's own 10 second limit.
    if ((timeout === 300 || timeout === 700) && typeof handler === "function") {
      dom.window.queueMicrotask(() => handler(...args));
      return 0;
    }
    if (typeof timeout === "number" && timeout >= 1000) {
      delays.push(timeout);
      // Storage awaits these callbacks without cancelling them. The longest
      // fixture needs 31 turns. Yield to timers if a retry loop runs past 32.
      if (
        (timeout === 1000 || timeout === 3000) &&
        delays.length <= 32 &&
        typeof handler === "function"
      ) {
        dom.window.queueMicrotask(() => handler(...args));
        return 0;
      }
      return setTimeout(handler, 0, ...args);
    }
    return setTimeout(handler, timeout, ...args);
  };
  const calls: string[] = [];
  const navigation = { paths: [] as unknown[], fail: false };
  const flags = { fail: false, needsFix: false, unsafe: false, loadError };
  const graph: {
    calls: { query: string; variables?: Record<string, unknown> }[];
    reply?: (variables?: Record<string, unknown>, query?: string) => Promise<unknown>;
  } = { calls: [] };
  const mutation: {
    run?: (name: string, payload?: unknown) => Promise<unknown>;
  } = {};
  const names = [
    "App permissions",
    "Software space",
    "Issue links",
    "Property write",
    "SQL storage",
  ];
  Object.assign(dom.window, {
    testBridge: {
      async graph(query: string, variables?: Record<string, unknown>) {
        graph.calls.push({ query, variables });
        if (!graph.reply) throw new dom.window.Error("Teamwork Graph is unavailable in this fixture.");
        return graph.reply(variables, query);
      },
      router: {
        async open(path: unknown) {
          navigation.paths.push(structuredClone(path));
          if (navigation.fail) throw new dom.window.Error("The work item could not be opened.");
        },
      },
      async invoke(name: string, payload?: unknown) {
        calls.push(name);
        const response = await respond?.(name, payload);
        if (response !== undefined) return response;
        if (name === "preflightWorkflow")
          return { ok: true, value: { compatible: true, message: "Workflow is ready for setup." } };
        if (name === "previewInvestigation")
          return { ok: true, value: previewValue };
        if (
          (name === "bootstrap" &&
            flags.loadError &&
            flags.loadError !== "types") ||
          (name === "projectDetails" && flags.loadError === "types")
        )
          return { ok: false, error: `${flags.loadError} could not be read.` };
        if (mutation.run) {
          if (
            [
              "saveSettings",
              "createSample",
              "resetSample",
              "runLookBack",
              "installReleaseGate",
            ].includes(name)
          )
            return mutation.run(name, payload);
        }
        if (name === "selfTest") {
          if (flags.fail)
            return {
              ok: false,
              error: "Jira administrator permission is required.",
            };
          return {
            ok: true,
            value: {
              ok: !flags.needsFix,
              sampleReady: sample.ready,
              reference: passedReference,
              optional: [],
              checks: names.map((entry, index) => ({
                name: entry,
                ok: !flags.needsFix || index !== 2,
                message: flags.unsafe
                  ? '<img src=x onerror="window.injected=true">'
                  : flags.needsFix && index === 2
                    ? "Finish Create sample lab to restore missing links."
                    : "Verified.",
              })),
            },
          };
        }
        if (name === "projectDetails")
          return {
            ok: true,
            value: {
              issueTypes: [
                { id: "6", name: "Bug" },
                { id: "2", name: "Task" },
              ],
            },
          };
        if (name === "bootstrap") {
          const generation = sample.generation ?? sample.operation ??
            (sample.count || sample.creating || sample.resetting || sample.resetRequired ? SAMPLE_GENERATION : undefined);
          return {
            ok: true,
            ...(bootstrapAgentSync ? { agentSync: bootstrapAgentSync } : {}),
            value: {
              settings: configured || saved.projectId
                ? {
                    projectId: "1",
                    issueTypeId: "2",
                    linkTypeId: "3",
                    policy: "step",
                    writeBack: "system",
                    recordsMode: "jira",
                    ...saved,
                  }
                : null,
              settingsVersion: configured || saved.projectId ? "a".repeat(64) : null,
              projects: [
                { id: "1", key: "DEMO", name: "Fictional demo space" },
                { id: "5", key: "OPS", name: "Fictional operations space" },
              ],
              linkTypes: [
                { id: "7", name: "Blocks" },
                { id: "3", name: "Relates" },
              ],
              recordsMode: "jira",
              sample: {
                ...sample,
                generation: sample.resetOperation ? undefined : generation || undefined,
                operation: sample.creating && !sample.resetting && !sample.resetRequired
                  ? sample.operation : undefined,
              },
              samples: SELECTABLE_SAMPLES.map((id) => ({
                id,
                name: SAMPLES[id].name,
              })),
              defaultSample: DEFAULT_SAMPLE_ID,
              failure: sample.count ? { id: "4", key: "DEMO-4" } : null,
              ...bootstrapExtra,
            },
          };
        }
        throw new Error(`Unexpected operation ${name}`);
      },
    },
  });
  dom.window.eval(bundle.outputFiles[0].text);
  const document = dom.window.document;
  const button = document.getElementById("self-test") as HTMLButtonElement;
  const results = document.getElementById(
    "self-test-results",
  ) as HTMLOListElement;
  const status = document.getElementById("status")!;
  const settled = async () =>
    waitFor(
      () =>
        assert.equal(
          document.getElementById("admin")!.getAttribute("aria-busy"),
          "false",
        ),
      { container: document.body },
    );
  await settled();
  return {
    dom,
    document,
    button,
    results,
    status,
    calls,
    navigation,
    flags,
    mutation,
    settled,
    delays,
    graph,
  };
}

test("Start here explains the non-contributor install, solo decision reversal and manual gate", async () => {
  const f = await fixture(false);
  const steps = f.document.querySelectorAll("#start-here ol.steps > li");
  assert.equal(steps.length, 8);
  assert.match(steps[0].textContent!, /No developer account or\s+contributor/);
  assert.match(steps[0].textContent!, /Ask an organization administrator/);
  assert.match(steps[0].textContent!.replace(/\s+/g, " "), /Manage apps, then choose Configure for this app to open its Lab settings page\. Changing Lab settings requires Administer Jira\./);
  assert.match(steps[1].textContent!, /software space/);
  assert.match(steps[2].textContent!, /Look-back\s+panel/);
  const text = (index: number) => steps[index].textContent!.replace(/\s+/g, " ").trim();
  assert.match(text(2), /Review containment.*Draft notice.*GP-26Q2/);
  assert.match(text(3), /fictional sample technician.*Approve release/);
  assert.match(text(4), /^Load the corrected export\./);
  assert.match(text(4), /CSV import/);
  assert.match(text(4), /Load corrected export, then Preview import/);
  assert.match(text(5), /^Check release and withdraw the draft\./);
  assert.match(text(5), /Withdraw draft/);
  assert.match(text(6), /Repair hold/);
  assert.match(text(6), /different person/);
  assert.match(text(6), /On the corrected sample, the fictional technician holds the lot again/);
  assert.match(text(6), /Approve release[^.]*try the release transition\. The Containment gate now permits release\. Jira still applies its other workflow rules/);
  assert.match(text(6), /a new hold on changed evidence belongs to the person placing it/);
  assert.match(text(6), /Repairing a Jira marker on the same evidence keeps the original holder/);
  assert.match(text(6), /Print, Download or Attach record/);
  assert.match(text(7), /^Preview 14 July\./);
  assert.match(text(7), /Clear preview/);
  assert.equal(
    f.document.querySelectorAll("#gate-title ~ details li").length,
    2,
  );
  assert.equal(f.button.disabled, true, "Self-test waits for loaded settings");
});

test("first open collapses the Start here guide, hides the release gate, gates Self-test and keeps one primary setup action", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3", generation: "" });
  const doc = f.document;
  const guide = doc.querySelector("#start-here details") as HTMLDetailsElement;
  assert.ok(guide, "the Start here steps sit in a disclosure");
  assert.equal(guide.open, false, "collapsed by default");
  assert.equal(guide.querySelector("summary")!.textContent!.trim(), "Step-by-step guide (8 steps)");
  assert.equal(guide.querySelectorAll("ol.steps > li").length, 8, "the list stays in the DOM");
  assert.ok(doc.querySelector("#start-here > p"), "the closing note stays outside the disclosure");
  const gate = doc.getElementById("release-gate")!;
  assert.equal(gate.hidden, true, "the release gate section is hidden until a sample exists");
  assert.equal((doc.getElementById("install-gate") as HTMLButtonElement).disabled, true);
  assert.equal(f.button.disabled, true, "Self-test waits for loaded settings");
  f.button.click();
  await f.settled();
  assert.equal(f.calls.includes("selfTest"), false, "a first-open click does not run Self-test");
  assert.equal(f.results.hidden, true);
  assert.equal(doc.getElementById("problem")!.hidden, true);
  assert.deepEqual(
    primaryActions(f),
    ["prepare-walkthrough"],
    "the guided setup action is the single primary action on first open",
  );
  assert.equal((doc.getElementById("save") as HTMLButtonElement).classList.contains("primary"), false);
  assert.equal((doc.getElementById("create") as HTMLButtonElement).classList.contains("primary"), false);
});

function primaryActions(f: Awaited<ReturnType<typeof fixture>>): string[] {
  return [...f.document.querySelectorAll("button.primary")]
    .filter((button) => !button.closest("[hidden]"))
    .map((button) => button.id);
}

test("admin footer links the published Privacy and Terms pages", async () => {
  const f = await fixture(false);
  assert.deepEqual(
    [...f.document.querySelectorAll("footer a[href]")].map((link) => [
      link.textContent,
      link.getAttribute("href"),
    ]),
    [["Privacy", "https://ridwannurudeen.github.io/containment-legal/privacy"], ["Terms", "https://ridwannurudeen.github.io/containment-legal/terms"]],
  );
  (f.document.getElementById("privacy-link") as HTMLAnchorElement).click();
  (f.document.getElementById("terms-link") as HTMLAnchorElement).click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(f.navigation.paths, ["https://ridwannurudeen.github.io/containment-legal/privacy", "https://ridwannurudeen.github.io/containment-legal/terms"]);
});

test("guided setup offers fresh-space recovery advice", async () => {
  const f = await fixture(false);
  assert.match(f.document.getElementById("setup-rail-help")!.textContent!, /If setup stalls, use a fresh space\./);
});

test("a ready mass-v3 sample keeps one primary until Jira refusal is verified", async () => {
  let verified = false;
  const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3" }, (name) => {
    if (name === "installReleaseGate")
      return { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate configured." } };
    if (name === "verifyReleaseGate")
      return verified ? verifiedReply : { ok: true, value: { verified: false, message: "Workflow protection is unverified." } };
  });
  const r = rail(f);
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  r.prepare.click();
  await f.settled();
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  const panelHelp = f.document.getElementById("open-failure-help")!;
  assert.equal(panelHelp.hidden, r.openFailure.hidden);
  verified = true;
  r.prepare.click();
  await f.settled();
  assert.deepEqual(primaryActions(f), ["open-failure"]);
  assert.equal(panelHelp.hidden, false);
  assert.match(panelHelp.textContent!, /View app actions\s+icon under the title and choose Look-back/);
  assert.ok(f.document.activeElement === r.openFailure);

  const release = f.document.getElementById("release-status") as HTMLInputElement;
  release.value = "Dispatch";
  release.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
});

test("alternative sample paths retain a single primary action", async () => {
  const ready = await fixture(true);
  assert.deepEqual(primaryActions(ready), ["open-investigation"]);
  const empty = await fixture(false, undefined, {}, { count: 0, ready: false }, undefined, undefined, { defaultSample: "thermal" });
  assert.deepEqual(primaryActions(empty), ["save"]);
});

test("saved settings without a sample reveal the release gate with Install enabled and Verify disabled", async () => {
  const f = await fixture(true, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  const doc = f.document;
  assert.equal(doc.getElementById("release-gate")!.hidden, false);
  assert.equal((doc.getElementById("install-gate") as HTMLButtonElement).disabled, false);
  assert.equal((doc.getElementById("verify-gate") as HTMLButtonElement).disabled, true);
});

test("a ready sample reveals the release gate and enables Self-test", async () => {
  const f = await fixture(true);
  const doc = f.document;
  assert.equal(doc.getElementById("release-gate")!.hidden, false);
  assert.equal(f.button.disabled, false);
  assert.equal((doc.getElementById("create") as HTMLButtonElement).classList.contains("primary"), false, "the manual button stays secondary to guided setup");
});

test("Start here routes to the populated investigation before optional release setup", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false });
  const steps = [...f.document.querySelectorAll("#start-here ol.steps > li")].map(
    (step) => step.textContent!.replace(/\s+/g, " ").trim(),
  );
  assert.match(steps[1], /Save settings.*Create sample lab.*Open investigation.*Look-back/);
  assert.doesNotMatch(steps[1], /Self-test|Install release gate|Verify on held sample lot/);
  const gate = f.document.getElementById("gate-title")!.parentElement!;
  assert.match(gate.textContent!, /Optional release gate/);
  assert.match(gate.textContent!, /Install release gate/);
  assert.match(gate.textContent!, /Verify on held sample lot/);
  assert.match(gate.textContent!, /Workflow protection remains unverified until/);
  const refused = steps[3].indexOf("release transition");
  const approved = steps[3].indexOf("choose Approve release");
  assert.ok(refused >= 0 && approved > refused, "Jira refuses before the approval is recorded");
  assert.match(steps[3], /leave the lot unreleased/i);
  assert.match(steps[3], /With verified workflow protection/);
  assert.match(steps[5], /With verified workflow protection/);
});

test("Start here and the judge guide make BAL-01 the correction and preview July after release", async () => {
  const f = await fixture(false);
  const steps = [...f.document.querySelectorAll("#start-here ol.steps > li")].map(
    (step) => step.textContent!.replace(/\s+/g, " ").trim(),
  );
  assert.equal(steps.length, 8);
  assert.match(steps[4], /GP-BAL01-03 and GP-BAL01-20/);
  assert.match(steps[5], /49 conforming, 8 failing and 8 indeterminate/);
  assert.match(steps[5], /GP-26Q2 remains.*Customer B leaves review.*from 7 to 8/);
  assert.match(steps[7], /16 to 11.*Clear preview.*Nothing is saved/);
  assert.doesNotMatch(steps.slice(0, 7).join(" "), /Approve onset|GP-BAL03/);
  const guide = await readFile("../docs/release/judge-guide.md", "utf8");
  const journey = guide.split("## Optional")[0];
  assert.match(journey, /Create sample lab\*\*[^*]*\*\*Open investigation\*\*.*Finish optional sample setup.*Install release gate.*Verify on held sample lot.*Approve release/s);
  assert.match(journey, /GP-BAL01-03.*GP-BAL01-20/);
  assert.match(journey, /49 conforming, 8 failing and 8 indeterminate/);
  assert.match(journey, /Withdraw draft.*Repair hold.*Preview 14 July/s);
  assert.match(journey, /16 to 11.*54 conforming, 4 failing and 7 indeterminate/);
  assert.match(journey, /Clear preview/);
  assert.doesNotMatch(journey, /Approve onset|GP-BAL03/);
});

test("admin copy names Lab settings and Guided setup without internal hero wording", async () => {
  const html = await readFile("static/index.html", "utf8");
  const source = await readFile("static/admin.ts", "utf8");
  assert.doesNotMatch(html, /hero walkthrough/i);
  assert.doesNotMatch(source, /hero walkthrough/i);
  assert.doesNotMatch(html, /Configure page|Configuration requires/);
  const f = await fixture(false);
  assert.equal(
    (f.document.getElementById("prepare-walkthrough") as HTMLButtonElement).textContent!.trim(),
    "Run guided setup",
  );
  assert.equal(
    f.document.getElementById("setup-rail")!.getAttribute("aria-label"),
    "Guided setup steps",
  );
  const firstStep = f.document.querySelector("#start-here ol.steps > li")!;
  assert.match(
    firstStep.textContent!.replace(/\s+/g, " "),
    /Manage apps, then choose Configure for this app to open its Lab settings page\. Changing Lab settings requires Administer Jira\./,
  );
});

test("a fresh site requires an explicit space choice before loading types or saving", async () => {
  const f = await fixture(false);
  const value = (id: string) =>
    (f.document.getElementById(id) as HTMLInputElement).value;
  assert.equal(value("project"), "");
  assert.equal(value("issue-type"), "");
  assert.equal(f.calls.includes("projectDetails"), false);
  assert.equal(value("link-type"), "3");
  assert.equal(value("policy"), "step");
  assert.equal(value("write-back"), "system");
  assert.equal(value("release-status"), "Done");
  assert(!f.calls.includes("saveSettings"));
  const save = f.document.getElementById("save") as HTMLButtonElement;
  assert.equal(save.disabled, false);
  assert.equal(
    (
      f.document.getElementById("settings-form") as HTMLFormElement
    ).checkValidity(),
    false,
  );
  const project = f.document.getElementById("project") as HTMLSelectElement;
  project.value = "5";
  project.dispatchEvent(new f.dom.window.Event("change", { bubbles: true }));
  await f.settled();
  assert.equal(value("project"), "5");
  assert.equal(value("issue-type"), "2");
  assert.equal(f.calls.filter((name) => name === "projectDetails").length, 1);
  assert.equal(
    (
      f.document.getElementById("settings-form") as HTMLFormElement
    ).checkValidity(),
    true,
  );
  assert.equal(f.calls.includes("saveSettings"), false);
});

test("a new install opens populated evidence before finishing optional fictional workflow setup", async () => {
  const saved: Record<string, string> = {};
  const sample = { count: 0, ready: false, optionalSetup: false, id: "mass-v3", generation: "" };
  let phases = 0;
  const f = await fixture(false, undefined, saved, sample, (name, payload) => {
    if (name === "saveSettings") {
      assert.equal((payload as { projectId: string }).projectId, "5");
      saved.projectId = "5";
      return { ok: true, value: { message: "Settings saved." } };
    }
    if (name === "createSample") {
      phases++;
      if (phases === 1) {
        assert.deepEqual({ ...(payload as object) }, { sample: "mass-v3", projectId: "5", pauseAfterEvidence: true });
        sample.count = 18;
        sample.ready = true;
        sample.optionalSetup = true;
        sample.generation = SAMPLE_GENERATION;
        return { ok: true, value: { done: true, message: "Evidence ready." } };
      }
      assert.deepEqual({ ...(payload as object) }, { operation: SAMPLE_GENERATION, optionalSetup: true });
      if (phases === 2)
        return { ok: true, value: { done: false, operation: SAMPLE_GENERATION, message: "Bound the hold." } };
      return { ok: false, error: "The optional hold could not be finished." };
    }
    return undefined;
  }, "pending");
  const project = f.document.getElementById("project") as HTMLSelectElement;
  const create = f.document.getElementById("create") as HTMLButtonElement;
  const open = f.document.getElementById("open-investigation") as HTMLButtonElement;
  assert.ok(open);
  assert.equal(open.hidden, true);
  assert.equal(create.disabled, true);
  project.value = "5";
  project.dispatchEvent(new f.dom.window.Event("change", { bubbles: true }));
  await f.settled();
  assert.equal(create.disabled, true);
  (f.document.getElementById("save") as HTMLButtonElement).click();
  await f.settled();
  assert.ok(f.document.activeElement === create);
  create.click();
  await f.settled();
  assert.equal(open.hidden, false);
  assert.equal(open.disabled, false);
  assert.match(create.textContent!, /Finish optional sample setup/);
  assert.ok(f.document.activeElement === open);
  assert.ok(open.compareDocumentPosition(f.document.getElementById("settings-form")!) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.deepEqual(f.navigation.paths, []);
  open.click();
  await f.settled();
  assert.deepEqual(f.navigation.paths, [{ target: "module", moduleKey: "asfound-lab", projectKey: "OPS" }]);
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails", "saveSettings", "bootstrap", "projectDetails", "createSample", "bootstrap"]);
  create.click();
  await f.settled();
  assert.equal(open.disabled, false);
  assert.match(f.document.getElementById("error")!.textContent!, /optional hold could not be finished/);
});

test("a populated site prioritizes its investigation and retains the direct failure link", async () => {
  const f = await fixture();
  const open = f.document.getElementById("open-investigation") as HTMLButtonElement;
  assert.ok(open);
  assert.ok(open.compareDocumentPosition(f.document.getElementById("settings-form")!) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.deepEqual(f.navigation.paths, []);
  f.navigation.fail = true;
  open.click();
  await f.settled();
  assert.match(f.document.getElementById("error")!.textContent!, /work item could not be opened/);
  f.navigation.fail = false;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  (f.document.getElementById("open-failure") as HTMLButtonElement).click();
  await f.settled();
  const target = { target: "module", moduleKey: "asfound-lab", projectKey: "DEMO" };
  assert.deepEqual(f.navigation.paths, [target, target, "/browse/DEMO-4"]);
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails"]);
});

test("the guide reaches the investigation before finishing the sample and verifying the gate", async () => {
  const sample = { count: 0, ready: false, id: "mass-v3", generation: "", optionalSetup: false };
  const steps: string[] = [];
  const f = await fixture(true, undefined, {}, sample, (name, payload) => {
    if (name === "createSample") {
      if (!sample.ready) {
        Object.assign(sample, { count: 18, ready: true, generation: SAMPLE_GENERATION, optionalSetup: true });
        steps.push("create");
      } else {
        assert.deepEqual({ ...(payload as object) }, { operation: SAMPLE_GENERATION, optionalSetup: true });
        sample.optionalSetup = false;
        steps.push("finish");
      }
      return { ok: true, value: { done: true, message: "Ready." } };
    }
    if (name === "selfTest") steps.push("test");
    if (name === "installReleaseGate" || name === "verifyReleaseGate") {
      steps.push(name);
      return name === "installReleaseGate"
        ? { ok: true, value: { message: "Checked.", installed: true, transitionCount: 1 } }
        : { ok: true, value: { message: "Checked.", verified: true } };
    }
  });
  const button = (id: string) => f.document.getElementById(id) as HTMLButtonElement;
  for (const id of ["create", "open-investigation", "self-test", "create", "install-gate", "verify-gate"]) {
    assert.equal(button(id).disabled, false, id);
    if (id === "open-investigation") assert.equal(button("verify-gate").disabled, true);
    button(id).click();
    await f.settled();
    if (id === "open-investigation") {
      assert.equal(f.navigation.paths.length, 1);
      steps.push("open");
    }
  }
  assert.deepEqual(steps, ["create", "open", "test", "finish", "installReleaseGate", "verifyReleaseGate"]);
});

test("reloading paused creation exposes the investigation without replaying optional setup", async () => {
  const f = await fixture(true, undefined, {}, {
    count: 18, ready: true, optionalSetup: true, id: "mass-v3", generation: SAMPLE_GENERATION,
  });
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails"]);
  const open = f.document.getElementById("open-investigation") as HTMLButtonElement;
  assert.equal(open.hidden, false);
  assert.equal(open.disabled, false);
  assert.equal((f.document.getElementById("verify-gate") as HTMLButtonElement).disabled, true);
  f.button.click();
  await f.settled();
  assert.match(f.status.textContent!, /Investigation ready/i);
  assert.match(f.document.getElementById("sample-state")!.textContent!, /fictional hold and onset proposal/i);
  assert.equal((f.document.getElementById("run") as HTMLButtonElement).disabled, false);
});

test("investigation readiness keeps unchecked workflow protection separate", async () => {
  const f = await fixture();
  f.button.click();
  await f.settled();
  assert.match(f.status.textContent!, /Investigation ready/);
  assert.match(
    f.document.getElementById("gate-protection")!.textContent!,
    /Run Self-test to check workflow protection/,
  );
  assert.equal(f.calls.includes("verifyReleaseGate"), false);
});

test("passing core checks cannot announce readiness for an unfinished sample", async () => {
  const f = await fixture(true, undefined, {}, {
    count: 18, ready: false, creating: true, id: "mass-v3",
  }, (name) => name === "selfTest"
    ? { ok: true, value: { ok: true, sampleReady: false, checks: [], reference: passedReference, optional: [] } }
    : undefined);
  f.button.click();
  await f.settled();
  assert.doesNotMatch(f.status.textContent!, /Investigation ready/);
  assert.match(f.status.textContent!, /Core setup self-test passed.*Finish Create sample lab/);
  assert.equal((f.document.getElementById("run") as HTMLButtonElement).disabled, true);
});

test("Self-test withdraws an open investigation when another administrator replaces it with incomplete inputs", async () => {
  const sample = { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION, optionalSetup: true };
  const f = await fixture(true, undefined, {}, sample, (name) => {
    if (name !== "selfTest") return;
    Object.assign(sample, { ready: false, generation: REPLACEMENT_GENERATION, optionalSetup: false });
    return { ok: true, value: { ok: true, sampleReady: false, checks: [], reference: passedReference, optional: [] } };
  });
  const open = f.document.getElementById("open-investigation") as HTMLButtonElement;
  assert.equal(open.hidden, false);
  f.button.click();
  await f.settled();
  assert.doesNotMatch(f.status.textContent!, /Investigation ready/);
  assert.equal(open.hidden, true);
  assert.equal(open.disabled, true);
  assert.equal((f.document.getElementById("run") as HTMLButtonElement).disabled, true);
  assert.equal((f.document.getElementById("verify-gate") as HTMLButtonElement).disabled, true);
  assert.equal(f.calls.includes("createSample"), false);
});

test("Self-test cannot leave an old investigation enabled when the refreshed settings are unavailable", async () => {
  const f = await fixture();
  f.flags.loadError = "SQL";
  f.button.click();
  await f.settled();
  assert.equal((f.document.getElementById("open-investigation") as HTMLButtonElement).disabled, true);
  assert.doesNotMatch(f.status.textContent!, /Investigation ready/);
  assert.equal(f.document.getElementById("problem")!.hidden, false);
});

test("workflow verification is explicit, reports its recorded result and clears on settings edits", async () => {
  const f = await fixture(
    true,
    undefined,
    { releaseStatus: "Done" },
    { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION },
    (name, payload) => {
      if (name !== "verifyReleaseGate") return undefined;
      assert.deepEqual({ ...(payload as Record<string, unknown>) }, {
        generation: SAMPLE_GENERATION, projectId: "1", issueTypeId: "2", releaseStatus: "Done",
      });
      return {
        ok: true,
        value: {
          verified: true,
          message:
            "Workflow protection verified. Recorded Jira refusal on transition 31. Status stayed Held.",
        },
      };
    },
  );
  const verify = f.document.getElementById("verify-gate") as HTMLButtonElement;
  assert.equal(verify.disabled, false);
  assert.match(
    f.document.getElementById("gate-verification-help")!.textContent!,
    /attempts release on the fictional held sample lot/,
  );
  assert.equal(f.calls.includes("verifyReleaseGate"), false);
  verify.click();
  await f.settled();
  assert.equal(
    f.calls.filter((name) => name === "verifyReleaseGate").length,
    1,
  );
  assert.match(
    f.document.getElementById("gate-protection")!.textContent!,
    /^Workflow protection verified\. Recorded Jira refusal/,
  );
  f.document
    .getElementById("project")!
    .dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal(verify.disabled, true);
  assert.match(
    f.document.getElementById("gate-protection")!.textContent!,
    /Run Self-test to check workflow protection/,
  );
});

for (const sample of [
  { count: 18, ready: false, id: "mass-v3" },
  { count: 18, ready: false, id: "mass-v3", resetting: true },
  { count: 16, ready: true, id: "mass-v2" },
  { count: 18, ready: true, id: "mass-v3", generation: "" },
])
  test(`workflow verification needs the completed mass-v3 sample (${JSON.stringify(sample)})`, async () => {
    const f = await fixture(true, undefined, {}, sample);
    const verify = f.document.getElementById(
      "verify-gate",
    ) as HTMLButtonElement;
    assert.equal(verify.disabled, true);
    verify.click();
    assert.equal(f.calls.includes("verifyReleaseGate"), false);
  });

test("Retry after an ambiguous workflow verification only reloads setup", async () => {
  const f = await fixture(
    true,
    undefined,
    {},
    { count: 18, ready: true, id: "mass-v3" },
    (name) =>
      name === "verifyReleaseGate"
        ? {
            ok: false,
            error: "Transition outcome unavailable. Inspect the fictional lot.",
          }
        : undefined,
  );
  (f.document.getElementById("verify-gate") as HTMLButtonElement).click();
  await f.settled();
  assert.match(
    f.document.getElementById("error")!.textContent!,
    /Transition outcome unavailable/,
  );
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(
    f.calls.filter((name) => name === "verifyReleaseGate").length,
    1,
  );
  assert.equal(f.calls.filter((name) => name === "bootstrap").length, 2);
  assert.match(
    f.document.getElementById("gate-protection")!.textContent!,
    /Run Self-test to check workflow protection/,
  );
});

test("self-test restores the workflow protection receipt independently of investigation readiness", async () => {
  const f = await fixture(true, undefined, {}, undefined, (name) =>
    name === "selfTest"
      ? {
          ok: true,
          value: {
            ok: true,
            sampleReady: true,
            checks: [],
            reference: passedReference,
            optional: [
              {
                name: "Workflow protection",
                ok: true,
                message: "Workflow protection verified. Jira refused release and the status stayed Held.",
              },
            ],
          },
        }
      : undefined,
  );
  f.button.click();
  await f.settled();
  assert.match(f.status.textContent!, /Investigation ready/);
  assert.match(
    f.document.getElementById("gate-protection")!.textContent!,
    /^Workflow protection verified\. Jira refused/,
  );
});

test("reopened Setup points an administrator to the saved refusal after sample approval", async () => {
  const receipt = "Workflow protection verified in Jira on 2026-12-15. The fictional lot stayed Held.";
  const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3" }, (name) => {
    if (name === "verifyReleaseGate") assert.fail("An approved sample cannot replay the check.");
    if (name !== "selfTest") return;
    return {
      ok: true,
      value: {
        ok: true, sampleReady: true, checks: [],
        reference: passedReference,
        optional: [{ name: "Workflow protection", ok: true, message: receipt }],
      },
    };
  });
  const protection = f.document.getElementById("gate-protection")!;
  assert.match(protection.textContent!, /Run Self-test.*recorded Jira refusal/i);
  assert.doesNotMatch(protection.textContent!, /install/i);
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  f.button.click();
  await f.settled();
  assert.equal(protection.textContent, receipt);
  assert.deepEqual(primaryActions(f), ["open-failure"]);
  f.mutation.run = async (name) => {
    assert.equal(name, "runLookBack");
    return { ok: true, value: { counts: previewValue.report.counts, policy: "step", hash: previewValue.report.hash } };
  };
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.match(f.status.textContent!, /Sample look-back saved/);
  assert.equal(protection.textContent, receipt);
  assert.deepEqual(primaryActions(f), ["open-failure"]);
  f.button.click();
  await f.settled();
  assert.equal(protection.textContent, receipt);
  assert.deepEqual(primaryActions(f), ["open-failure"]);
  assert.equal(f.calls.filter((name) => name === "selfTest").length, 2);
  assert.equal(f.calls.includes("verifyReleaseGate"), false);
});

type ProbeSample = {
  count: number;
  ready: boolean;
  optionalSetup?: boolean;
  resetRequired?: boolean;
  id?: string;
  generation?: string;
};

const LOOK_BACK_REPLY = {
  ok: true,
  value: {
    counts: previewValue.report.counts,
    policy: "step",
    hash: previewValue.report.hash,
  },
};

async function verifiedGuidedSetup(
  respond: (name: string, payload?: unknown) => unknown | Promise<unknown>,
  sample: ProbeSample = { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION },
  bootstrapExtra: Record<string, unknown> = {},
) {
  const f = await fixture(true, undefined, {}, sample, (name, payload) =>
    name === "installReleaseGate"
      ? { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate configured on 1 transition." } }
      : name === "verifyReleaseGate"
        ? verifiedReply
        : respond(name, payload),
  undefined, bootstrapExtra);
  const r = rail(f);
  r.prepare.click();
  await f.settled();
  assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
  assert.deepEqual(primaryActions(f), ["open-failure"]);
  return { f, r };
}

test("sample look-back after guided setup keeps the Jira receipt, Done rail and open-failure primary", async () => {
  const { f, r } = await verifiedGuidedSetup((name) =>
    name === "runLookBack" ? LOOK_BACK_REPLY : undefined,
  );
  const receipt = r.protection();
  assert.match(receipt, /^Workflow protection verified\. Recorded Jira refusal/);
  assert.equal(r.openFailure.textContent, "Open failed calibration DEMO-4");
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.match(f.status.textContent!, /Sample look-back saved/);
  assert.equal(r.protection(), receipt);
  assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
  assert.deepEqual(primaryActions(f), ["open-failure"]);
  assert.equal((f.document.getElementById("look-back") as HTMLElement).hidden, false);
});

test("refused sample look-back on an unchanged setup keeps the verified setup and a successful Retry keeps it too", async () => {
  let attempts = 0;
  const { f, r } = await verifiedGuidedSetup((name) => {
    if (name !== "runLookBack") return;
    attempts += 1;
    return attempts === 1
      ? { ok: false, error: "Lab setup or another operation is running; retry shortly." }
      : LOOK_BACK_REPLY;
  });
  const receipt = r.protection();
  assert.match(receipt, /^Workflow protection verified\. Recorded Jira refusal/);
  assert.equal(r.openFailure.textContent, "Open failed calibration DEMO-4");
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(r.error(), "Lab setup or another operation is running; retry shortly.");
  assert.equal(r.protection(), receipt);
  assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
  assert.deepEqual(primaryActions(f), ["open-failure"]);
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(attempts, 2);
  assert.match(f.status.textContent!, /Sample look-back saved/);
  assert.equal(r.protection(), receipt);
  assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
  assert.deepEqual(primaryActions(f), ["open-failure"]);
});

for (const [label, change] of [
  ["loses ready", (sample: ProbeSample) => { sample.ready = false; }],
  ["gains resetRequired", (sample: ProbeSample) => { sample.ready = false; sample.resetRequired = true; }],
  ["gains optionalSetup", (sample: ProbeSample) => { sample.optionalSetup = true; }],
] as const) {
  test(`sample look-back does not restore the verified setup when the same generation ${label}`, async () => {
    const sample: ProbeSample = { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION };
    const { f, r } = await verifiedGuidedSetup((name) => {
      if (name !== "runLookBack") return;
      change(sample);
      return LOOK_BACK_REPLY;
    }, sample);
    (f.document.getElementById("run") as HTMLButtonElement).click();
    await f.settled();
    assert.match(f.status.textContent!, /Sample look-back saved/);
    assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
    assert.match(r.protection(), /Run Self-test to check workflow protection/);
    assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
  });
}

test("successful sample look-back moves focus to the visible result, including after Retry", async () => {
  const direct = await verifiedGuidedSetup((name) =>
    name === "runLookBack" ? LOOK_BACK_REPLY : undefined,
  );
  const output = direct.f.document.getElementById("look-back") as HTMLElement;
  (direct.f.document.getElementById("run") as HTMLButtonElement).click();
  await direct.f.settled();
  assert.equal(output.hidden, false);
  assert.ok(
    direct.f.document.activeElement === output,
    "a successful look-back moves focus to its visible result",
  );

  let attempts = 0;
  const { f, r } = await verifiedGuidedSetup((name) => {
    if (name !== "runLookBack") return;
    attempts += 1;
    return attempts === 1
      ? { ok: false, error: "Lab setup or another operation is running; retry shortly." }
      : LOOK_BACK_REPLY;
  });
  const retried = f.document.getElementById("look-back") as HTMLElement;
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(f.document.activeElement?.id, "error");
  assert.equal(r.error(), "Lab setup or another operation is running; retry shortly.");
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(attempts, 2);
  assert.equal(retried.hidden, false);
  assert.match(f.status.textContent!, /Sample look-back saved/);
  assert.ok(
    f.document.activeElement === retried,
    "a successful look-back Retry moves focus to its visible result",
  );
  assert.deepEqual(primaryActions(f), ["open-failure"]);
});

for (const label of ["malformed", "lost"]) {
  test(`verified setup survives a ${label} runLookBack reply through Retry`, async () => {
    let attempts = 0;
    const { f, r } = await verifiedGuidedSetup((name) => {
      if (name !== "runLookBack") return;
      if (++attempts === 1) {
        if (label === "lost") throw new Error("bridge lost");
        return { ok: true, value: { nonsense: 1 } };
      }
      return LOOK_BACK_REPLY;
    });
    const receipt = r.protection();
    const output = f.document.getElementById("look-back") as HTMLElement;
    (f.document.getElementById("run") as HTMLButtonElement).click();
    await f.settled();
    assert.equal(
      r.error(),
      "Forge did not confirm the sample look-back. Choose Retry to run it again.",
    );
    assert.equal(r.protection(), receipt);
    assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
    assert.deepEqual(primaryActions(f), ["open-failure"]);
    const retry = f.document.getElementById("retry") as HTMLButtonElement;
    assert.equal(retry.textContent, "Retry");
    retry.click();
    await f.settled();
    assert.equal(attempts, 2);
    assert.equal(r.protection(), receipt);
    assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
    assert.deepEqual(primaryActions(f), ["open-failure"]);
    assert.equal(output.hidden, false);
    assert.match(f.status.textContent!, /Sample look-back saved/);
  });
}

test("sample look-back after another tab removes the sample falls back to guided setup", async () => {
  const sample: ProbeSample = { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION };
  const { f, r } = await verifiedGuidedSetup((name) => {
    if (name !== "runLookBack") return;
    Object.assign(sample, { count: 0, ready: false, generation: undefined });
    return { ok: false, error: "Create the sample lab before running its look-back." };
  }, sample);
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(r.error(), "Create the sample lab before running its look-back.");
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  assert.equal(r.openFailure.hidden, true);
  assert.match(r.protection(), /Run Self-test to check workflow protection/);
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
});

test("sample look-back reporting success after another tab replaces the sample drops the deleted key", async () => {
  const sample: ProbeSample = { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION };
  const extra: Record<string, unknown> = {
    settingsVersion: "a".repeat(64),
    failure: { id: "4", key: "DEMO-4" },
  };
  const { f, r } = await verifiedGuidedSetup((name) => {
    if (name !== "runLookBack") return;
    sample.generation = REPLACEMENT_GENERATION;
    extra.failure = { id: "9", key: "DEMO-9" };
    return LOOK_BACK_REPLY;
  }, sample, extra);
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.match(f.status.textContent!, /Sample look-back saved/);
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  assert.equal(r.openFailure.textContent, "Open failed calibration DEMO-9");
  assert.match(r.protection(), /Run Self-test to check workflow protection/);
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
});

test("sample look-back after another tab changes settings demotes the verified setup", async () => {
  const extra: Record<string, unknown> = { settingsVersion: "a".repeat(64) };
  const { f, r } = await verifiedGuidedSetup((name) => {
    if (name !== "runLookBack") return;
    extra.settingsVersion = "b".repeat(64);
    return LOOK_BACK_REPLY;
  }, undefined, extra);
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.match(f.status.textContent!, /Sample look-back saved/);
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  assert.match(r.protection(), /Run Self-test to check workflow protection/);
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
});

test("sample look-back after another tab changes the failed calibration key falls back to guided setup", async () => {
  const extra: Record<string, unknown> = {
    settingsVersion: "a".repeat(64),
    failure: { id: "4", key: "DEMO-4" },
  };
  const { f, r } = await verifiedGuidedSetup((name) => {
    if (name !== "runLookBack") return;
    extra.failure = null;
    return LOOK_BACK_REPLY;
  }, undefined, extra);
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.match(f.status.textContent!, /Sample look-back saved/);
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  assert.equal(r.openFailure.hidden, true);
  assert.match(r.protection(), /Run Self-test to check workflow protection/);
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
});

test("sample look-back whose settings reload fails does not promote the cached failed calibration", async () => {
  const { f, r } = await verifiedGuidedSetup((name) =>
    name === "runLookBack" ? LOOK_BACK_REPLY : undefined,
  );
  f.flags.loadError = "SQL";
  (f.document.getElementById("run") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(r.error(), "SQL could not be read.");
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
  assert.equal(r.openFailure.disabled, true);
  assert.match(r.protection(), /Run Self-test to check workflow protection/);
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
});

test("Self-test cannot promote a saved refusal after settings change during its refresh", async () => {
  const extra = { settingsVersion: "a".repeat(64) };
  const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3" }, (name) => {
    if (name !== "selfTest") return;
    extra.settingsVersion = "b".repeat(64);
    return {
      ok: true,
      value: {
        ok: true, sampleReady: true, checks: [], reference: passedReference,
        optional: [{ name: "Workflow protection", ok: true, checked: true, message: "Prior verified refusal." }],
      },
    };
  }, undefined, extra);
  f.button.click();
  await f.settled();
  assert.match(f.status.textContent!, /Settings changed.*run Self-test again/i);
  assert.doesNotMatch(f.document.getElementById("gate-protection")!.textContent!, /Prior verified refusal/);
  assert.deepEqual(primaryActions(f), ["prepare-walkthrough"]);
});

test("saved settings are restored rather than preselected", async () => {
  const f = await fixture(true, undefined, {
    projectId: "5",
    issueTypeId: "6",
    linkTypeId: "7",
    policy: "bounded",
    writeBack: "none",
    releaseStatus: "Quality released",
  });
  const value = (id: string) =>
    (f.document.getElementById(id) as HTMLInputElement).value;
  assert.equal(value("project"), "5");
  assert.equal(value("issue-type"), "6");
  assert.equal(value("link-type"), "7");
  assert.equal(value("policy"), "bounded");
  assert.equal(value("write-back"), "none");
  assert.equal(value("release-status"), "Quality released");
});

test("saved settings without a release status show the old Released status", async () => {
  const f = await fixture();
  assert.equal(
    (f.document.getElementById("release-status") as HTMLInputElement).value,
    "Released",
  );
});

test("the onset choices use the Saved policy wording", async () => {
  const f = await fixture(false);
  assert.equal(
    f.document.querySelector('label[for="policy"]')!.textContent,
    "Saved policy",
  );
  assert.deepEqual(
    [...(f.document.getElementById("policy") as HTMLSelectElement).options].map(
      (option) => [option.value, option.textContent],
    ),
    [
      ["step", "Step change"],
      ["linear", "Gradual"],
      ["bounded", "Unknown timing"],
    ],
  );
  const text = f.document.body.textContent!;
  assert.match(text, /Explore onset/);
  assert.doesNotMatch(text, /onset model|sign/i);
});

test("Self-test renders all checks and removes stale results when settings are edited", async () => {
  const f = await fixture();
  f.button.click();
  await f.settled();
  assert.equal(f.results.hidden, false);
  assert.equal(f.results.children.length, 6);
  assert.ok(f.document.activeElement === f.results);
  assert.match(f.status.textContent!, /self-test passed/);
  const project = f.document.getElementById("project")!;
  project.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal(f.results.hidden, true);
  assert.equal(f.results.children.length, 0);
  assert.equal(f.button.disabled, true);
});

test("Configure focus targets after Self-test and guided setup keep a visible focus ring", async () => {
  const css = await readFile("static/admin.css", "utf8");
  assert.match(
    css,
    /\[tabindex="-1"\]:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ds-border-focused, var\(--focus\)\)/,
    "programmatic focus targets in Configure have a visible focus ring",
  );
  const f = await fixture();
  f.button.click();
  await f.settled();
  assert.ok(f.document.activeElement === f.results, "Self-test moves focus to its results");
  assert.equal(f.results.getAttribute("tabindex"), "-1");
  assert.equal(f.document.getElementById("look-back")!.getAttribute("tabindex"), "-1");
});

test("failed checks show their exact fix and a second run can pass", async () => {
  const f = await fixture();
  f.flags.needsFix = true;
  f.button.click();
  await f.settled();
  assert.match(f.results.textContent!, /Issue links: needs attention/);
  assert.match(
    f.results.textContent!,
    /Finish Create sample lab to restore missing links/,
  );
  assert.match(f.status.textContent!, /Setup needs attention/);
  f.flags.needsFix = false;
  f.button.click();
  await f.settled();
  assert.match(f.status.textContent!, /self-test passed/);
  assert.doesNotMatch(f.results.textContent!, /needs attention/);
});

test("fresh admin denial shows an error, preserves no pass and retries the real operation", async () => {
  const f = await fixture();
  f.flags.fail = true;
  f.button.click();
  await f.settled();
  assert.equal(f.results.hidden, true);
  assert.match(
    f.document.getElementById("error")!.textContent!,
    /administrator permission/,
  );
  f.flags.fail = false;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "selfTest").length, 2);
  assert.match(f.status.textContent!, /self-test passed/);
});

test("diagnostic messages are rendered as text rather than markup", async () => {
  const f = await fixture();
  f.flags.unsafe = true;
  f.button.click();
  await f.settled();
  assert.match(f.results.textContent!, /<img src=x/);
  assert.ok(f.results.querySelector("img") === null);
});

for (const error of ["SQL", "Jira", "types"] as const)
  test(`self-test remains available after initial ${error} loading fails`, async () => {
    const f = await fixture(true, error);
    assert.match(
      f.document.getElementById("error")!.textContent!,
      /could not be read/,
    );
    assert.equal(f.button.disabled, false);
    f.flags.needsFix = true;
    f.button.click();
    await f.settled();
    assert.equal(f.calls.filter((name) => name === "selfTest").length, 1);
    assert.equal(f.results.children.length, 6);
    assert.match(f.status.textContent!, /Setup needs attention/);
  });

for (const error of ["SQL", "Jira", "types"] as const)
  test(`successful diagnostics preserve Retry for failed ${error} settings loading`, async () => {
    const f = await fixture(true, error);
    f.button.click();
    await f.settled();
    assert.match(f.status.textContent!, /self-test passed/);
    assert.equal(f.results.children.length, 6);
    assert.equal(f.document.getElementById("problem")!.hidden, false);
    assert.match(
      f.document.getElementById("error")!.textContent!,
      /Lab settings have not loaded/,
    );
    assert.equal(
      (f.document.getElementById("settings-fields") as HTMLFieldSetElement)
        .disabled,
      true,
    );

    f.flags.loadError = undefined;
    (f.document.getElementById("retry") as HTMLButtonElement).click();
    await f.settled();
    assert.equal(f.calls.filter((name) => name === "bootstrap").length, 2);
    assert.equal(
      (f.document.getElementById("settings-fields") as HTMLFieldSetElement)
        .disabled,
      false,
    );
    assert.equal(f.document.getElementById("problem")!.hidden, true);
    assert.equal(f.status.textContent, "");
    assert.equal(f.results.hidden, true);
  });

test("failed then successful diagnostics retain the settings reload recovery", async () => {
  const f = await fixture(true, "SQL");
  f.flags.fail = true;
  f.button.click();
  await f.settled();
  assert.match(
    f.document.getElementById("error")!.textContent!,
    /administrator permission/,
  );
  f.flags.fail = false;
  f.button.click();
  await f.settled();
  assert.equal(f.document.getElementById("problem")!.hidden, false);
  assert.doesNotMatch(
    f.document.getElementById("error")!.textContent!,
    /administrator permission/,
  );
  f.flags.loadError = undefined;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "bootstrap").length, 2);
  assert.equal(f.calls.filter((name) => name === "selfTest").length, 2);
  assert.equal(
    (f.document.getElementById("settings-fields") as HTMLFieldSetElement)
      .disabled,
    false,
  );
});

test("Start here sends a newly failed calibration to its own Open link in Lab", async () => {
  const f = await fixture();
  const watch = f.document
    .querySelector("#start-here > p")!
    .textContent!.replace(/\s+/g, " ");
  assert.match(watch, /In Lab, open the calibration you just failed/);
  assert.doesNotMatch(watch, /Open the failed calibration\s+below/);
  assert.match(
    f.document.getElementById("open-failure")!.textContent!,
    /DEMO-4/,
  );
});

for (const [name, id] of [
  ["saveSettings", "save"],
  ["createSample", "create"],
  ["resetSample", "reset"],
  ["runLookBack", "run"],
  ["installReleaseGate", "install-gate"],
] as const)
  test(`diagnostics clear before ${name} starts and stay cleared if it fails`, async () => {
    const f = await fixture();
    f.button.click();
    await f.settled();
    assert.equal(f.results.children.length, 6);
    const observed: { hidden: boolean; count: number }[] = [];
    f.mutation.run = async (operation) => {
      assert.equal(operation, name);
      observed.push({
        hidden: f.results.hidden,
        count: f.results.children.length,
      });
      throw new f.dom.window.Error("Connection interrupted.");
    };
    if (name === "resetSample") {
      const confirmation = f.document.getElementById(
        "confirmation",
      ) as HTMLInputElement;
      confirmation.value = "RESET";
      confirmation.dispatchEvent(
        new f.dom.window.Event("input", { bubbles: true }),
      );
    }
    (f.document.getElementById(id) as HTMLButtonElement).click();
    await f.settled();
    assert.deepEqual(observed, [{ hidden: true, count: 0 }]);
    assert.equal(f.results.hidden, true);
    assert.equal(f.results.children.length, 0);
    assert.equal(
      f.document.getElementById("error")!.textContent!,
      name === "runLookBack"
        ? "Forge did not confirm the sample look-back. Choose Retry to run it again."
        : "Forge did not confirm this action. Refresh to see whether it finished before trying again.",
    );
  });

test("a reset interrupted after deleting a batch cannot retain passed diagnostics", async () => {
  const sample = { count: 16, ready: true, id: "mass-v2", resetting: false };
  const f = await fixture(true, undefined, {}, sample);
  f.button.click();
  await f.settled();
  const observed: { hidden: boolean; count: number }[] = [];
  f.mutation.run = async (name) => {
    assert.equal(name, "resetSample");
    observed.push({
      hidden: f.results.hidden,
      count: f.results.children.length,
    });
    if (observed.length === 1) {
      sample.count--;
      sample.ready = false;
      sample.resetting = true;
      return {
        ok: true,
        value: { done: false, message: "Deleted one sample work item.", operation: RESET_OPERATION },
      };
    }
    throw new f.dom.window.Error("Connection interrupted after deletion.");
  };
  const confirmation = f.document.getElementById(
    "confirmation",
  ) as HTMLInputElement;
  confirmation.value = "RESET";
  confirmation.dispatchEvent(
    new f.dom.window.Event("input", { bubbles: true }),
  );
  (f.document.getElementById("reset") as HTMLButtonElement).click();
  await f.settled();
  assert.deepEqual(observed, [
    { hidden: true, count: 0 },
    { hidden: true, count: 0 },
  ]);
  assert.equal(f.results.hidden, true);
  assert.equal(f.results.children.length, 0);
  assert.equal(f.document.getElementById("problem")!.hidden, false);
  assert.equal(
    f.document.getElementById("error")!.textContent!,
    "Forge did not confirm this action. Refresh to see whether it finished before trying again.",
  );
  assert.match(f.document.getElementById("sample-state")!.textContent!, /15 sample records remain/);
  for (const id of ["create", "run", "open-failure"])
    assert.equal((f.document.getElementById(id) as HTMLButtonElement).disabled, true, id);
  assert.equal((f.document.getElementById("reset") as HTMLButtonElement).disabled, true);
});

test("Retry after a lost final Reset reply only refreshes a replacement lab", async () => {
  const sample = { count: 1, ready: false, id: "mass-v2", generation: SAMPLE_GENERATION };
  const f = await fixture(true, undefined, {}, sample);
  const confirmation = f.document.getElementById("confirmation") as HTMLInputElement;
  const reset = f.document.getElementById("reset") as HTMLButtonElement;
  const payloads: unknown[] = [];
  f.mutation.run = async (name, payload) => {
    assert.equal(name, "resetSample");
    payloads.push(payload);
    Object.assign(sample, { count: 18, ready: true, id: "mass-v3", generation: REPLACEMENT_GENERATION });
    throw new f.dom.window.Error("Final Reset reply was lost.");
  };
  confirmation.value = "RESET";
  confirmation.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  reset.click();
  await f.settled();
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(payloads.length, 1);
  assert.deepEqual(structuredClone(payloads[0]), { confirmation: "RESET", generation: SAMPLE_GENERATION });
  assert.match(f.document.getElementById("sample-state")!.textContent!, /18 sample records ready/);
  assert.equal(confirmation.value, "");
  assert.equal(reset.disabled, true);
});

test("Create after another tab changes settings uses the visibly refreshed space and types", async () => {
  const saved = { projectId: "1", issueTypeId: "2" };
  const requests: string[] = [];
  const f = await fixture(true, undefined, saved, { count: 0, ready: false }, (name, payload) => {
    if (name === "projectDetails" && (payload as { projectId: string }).projectId === "5")
      return { ok: true, value: { issueTypes: [{ id: "8", name: "Story" }] } };
    return undefined;
  });
  const space = f.document.getElementById("project") as HTMLSelectElement;
  const type = f.document.getElementById("issue-type") as HTMLSelectElement;
  const create = f.document.getElementById("create") as HTMLButtonElement;
  f.mutation.run = async (name, payload) => {
    assert.equal(name, "createSample");
    const { projectId } = payload as { projectId: string };
    requests.push(`${space.value}:${type.value}:${projectId}`);
    return projectId === saved.projectId
      ? { ok: true, value: { done: true, message: "Ready." } }
      : { ok: false, error: "The saved software space changed." };
  };
  Object.assign(saved, { projectId: "5", issueTypeId: "8" });
  create.click();
  await f.settled();
  create.click();
  await f.settled();
  assert.deepEqual(requests, ["1:2:1", "5:8:5"]);
});

test("Create interrupted after a saved batch restores persisted controls without auto-resuming", async () => {
  const sample = { count: 0, ready: false, id: "mass-v2", creating: false, operation: "" };
  const f = await fixture(true, undefined, {}, sample);
  const payloads: unknown[] = [];
  f.mutation.run = async (name, payload) => {
    assert.equal(name, "createSample");
    payloads.push(payload);
    if (payloads.length === 1) {
      Object.assign(sample, { count: 1, creating: true, operation: SAMPLE_GENERATION });
      return { ok: true, value: { done: false, message: "Created first item.", operation: sample.operation } };
    }
    return { ok: false, error: "Connection interrupted during creation." };
  };
  (f.document.getElementById("create") as HTMLButtonElement).click();
  await f.settled();
  assert.deepEqual(structuredClone(payloads), [{ sample: "mass-v2", projectId: "1" }, { operation: SAMPLE_GENERATION }]);
  assert.match(f.document.getElementById("error")!.textContent!, /Connection interrupted during creation/);
  assert.match(f.document.getElementById("sample-state")!.textContent!, /1 sample records saved/);
  assert.equal((f.document.getElementById("sample-choice") as HTMLSelectElement).disabled, true);
  const confirmation = f.document.getElementById("confirmation") as HTMLInputElement;
  confirmation.value = "RESET";
  confirmation.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal((f.document.getElementById("reset") as HTMLButtonElement).disabled, false);
});

test("Retry after another tab resets a sample keeps the original continuation", async () => {
  const sample = { count: 0, ready: false, id: "mass-v2" };
  const f = await fixture(true, undefined, {}, sample);
  const payloads: unknown[] = [];
  f.mutation.run = async (name, payload) => {
    assert.equal(name, "createSample");
    payloads.push(payload);
    if (payloads.length === 1)
      return { ok: true, value: { done: false, message: "Created first item.", operation: RESET_OPERATION } };
    return { ok: false, error: "This sample setup is no longer active." };
  };
  (f.document.getElementById("create") as HTMLButtonElement).click();
  await f.settled();
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.deepEqual(structuredClone(payloads), [{ sample: "mass-v2", projectId: "1" }, { operation: RESET_OPERATION }, { operation: RESET_OPERATION }]);
});

test("Retry after an unacknowledged first Create refreshes without starting a new operation", async () => {
  const sample = { count: 0, ready: false, id: "mass-v2" };
  const f = await fixture(true, undefined, {}, sample);
  f.mutation.run = async () => { throw new f.dom.window.Error("Connection interrupted."); };
  (f.document.getElementById("create") as HTMLButtonElement).click();
  await f.settled();
  const before = f.calls.filter((name) => name === "bootstrap").length;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "createSample").length, 1);
  assert.equal(f.calls.filter((name) => name === "bootstrap").length, before + 1);
});

const thermalEnabled = OPTIONAL_SAMPLES.includes("thermal");
test("Create preselects mass-v3 and only offers samples enabled by the production switch", async () => {
  const f = await fixture(true, undefined, {}, { count: 0, ready: false });
  const choice = f.document.getElementById(
    "sample-choice",
  ) as HTMLSelectElement;
  assert.equal(choice.disabled, false);
  assert.equal(choice.value, "mass-v3");
  assert.deepEqual(
    [...choice.options].map((option) => [option.value, option.textContent]),
    [
      ["mass-v3", "Mass chain v3 (recommended)"],
      ["mass-v2", SAMPLES["mass-v2"].name],
      ...(thermalEnabled ? [["thermal", "Sterilisation temperature chain (fictional)"]] : []),
    ],
  );
  assert.ok(choice.closest("form") === null);
  const payloads: unknown[] = [];
  f.mutation.run = async (name, payload) => {
    assert.equal(name, "createSample");
    payloads.push(payload);
    return { ok: true, value: { done: true, message: "Ready." } };
  };
  const create = f.document.getElementById("create") as HTMLButtonElement;
  create.click();
  await f.settled();
  choice.value = "mass-v2";
  choice.dispatchEvent(new f.dom.window.Event("change", { bubbles: true }));
  create.click();
  await f.settled();
  choice.value = "thermal";
  assert.equal(choice.value, thermalEnabled ? "thermal" : "");
  choice.dispatchEvent(new f.dom.window.Event("change", { bubbles: true }));
  create.click();
  await f.settled();
  assert.equal(
    JSON.stringify(payloads),
    JSON.stringify([
      { sample: "mass-v3", projectId: "1", pauseAfterEvidence: true },
      { sample: "mass-v2", projectId: "1" },
      ...(thermalEnabled ? [{ sample: "thermal", projectId: "1" }] : []),
    ]),
  );
});

test("an interrupted mass-v2 site keeps its selected version when Create resumes", async () => {
  const f = await fixture(true, undefined, {}, {
    count: 7,
    ready: false,
    id: "mass-v2",
  });
  const choice = f.document.getElementById(
    "sample-choice",
  ) as HTMLSelectElement;
  assert.equal(choice.value, "mass-v2");
  assert.equal(choice.disabled, true);
  const payloads: unknown[] = [];
  f.mutation.run = async (name, payload) => {
    assert.equal(name, "createSample");
    payloads.push(payload);
    return { ok: true, value: { done: true, message: "Ready." } };
  };
  (f.document.getElementById("create") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(JSON.stringify(payloads), '[{"sample":"mass-v2","projectId":"1"}]');
});

for (const ready of [false, true])
  test(`an existing thermal site shows its labelled sample and can Reset (ready: ${ready})`, async () => {
    const f = await fixture(true, undefined, {}, {
      count: ready ? 13 : 4,
      ready,
      id: "thermal",
      ...(!ready ? { creating: true, operation: SAMPLE_GENERATION } : {}),
    });
    const button = (id: string) =>
      f.document.getElementById(id) as HTMLButtonElement;
    const choice = f.document.getElementById(
      "sample-choice",
    ) as HTMLSelectElement;
    const thermalOption = choice.querySelector<HTMLOptionElement>('option[value="thermal"]');
    if (thermalEnabled) {
      assert.equal(thermalOption?.textContent, SAMPLES.thermal.name);
      assert.equal(thermalOption?.disabled, false);
    } else {
      assert.ok(thermalOption === null);
    }
    assert.equal(choice.value, thermalEnabled ? "thermal" : "");
    assert.equal(choice.disabled, true);
    assert.equal(button("create").disabled, !thermalEnabled);
    assert.equal(button("run").disabled, !ready);
    const sampleState = f.document.getElementById("sample-state")!.textContent!;
    assert.ok(sampleState.includes(SAMPLES.thermal.name), sampleState);
    if (!ready) assert.match(sampleState, thermalEnabled ? /resumes setup/ : /Use Reset sample lab/);
    f.mutation.run = async (name, payload) => {
      assert.equal(name, "resetSample");
      assert.deepEqual(structuredClone(payload), { confirmation: "RESET", generation: SAMPLE_GENERATION });
      return { ok: true, value: { done: true, message: "Reset completed." } };
    };
    const confirmation = f.document.getElementById(
      "confirmation",
    ) as HTMLInputElement;
    confirmation.value = "RESET";
    confirmation.dispatchEvent(
      new f.dom.window.Event("input", { bubbles: true }),
    );
    assert.equal(button("reset").disabled, false);
    button("reset").click();
    await f.settled();
    assert.equal(f.calls.includes("resetSample"), true);
    assert.equal(f.calls.includes("createSample"), !ready && thermalEnabled);
  });

test("Self-test lists the computed reference-row agreement first", async () => {
  const message = (matched: number) =>
    `${matched} of 71 reference rows match. Computed now.`;
  let matched = 71;
  const f = await fixture(true, undefined, {}, { count: 16, ready: true, id: "mass-v3" }, (name) =>
    name === "selfTest"
      ? {
          ok: true,
          agentSync: "ready",
          value: {
            ok: matched === 71,
            sampleReady: true,
            checks: [{ name: "SQL storage", ok: true, message: "Ready." }],
            reference: {
              name: "Reference arithmetic",
              ok: matched === 71,
              message: message(matched),
            },
            optional: [],
          },
        }
      : undefined,
  );
  f.button.click();
  await f.settled();
  const first = f.results.children[0];
  assert.equal(f.results.children.length, 2);
  assert.match(first.textContent!, /^Reference arithmetic: passed/);
  assert.match(first.textContent!, /71 of 71 reference rows match/);
  matched = 70;
  f.button.click();
  await f.settled();
  assert.match(f.results.children[0].textContent!, /^Reference arithmetic: needs attention/);
  assert.match(f.results.children[0].textContent!, /70 of 71 reference rows match/);
  assert.match(f.status.textContent!, /Setup needs attention/);
});
test("native self-test ignores obsolete remote sync fields", async () => {
  const f = await fixture(true, undefined, {}, undefined, (name) =>
    name === "selfTest"
      ? {
          ok: true,
          agentSync: "unverified",
          value: {
            ok: true,
            sampleReady: true,
            checks: [{ name: "SQL storage", ok: true, message: "Ready." }],
            reference: passedReference,
            optional: [],
          },
        }
      : undefined,
    "pending",
  );
  assert.ok(f.document.getElementById("agent-sync") === null);
  f.button.click();
  await f.settled();
  assert.doesNotMatch(f.document.body.textContent!, /Agent synchronization/);
  assert.match(f.status.textContent!, /Core setup self-test passed/);
});

for (const stage of ["creating", "resetting", "complete"] as const)
  test(`native setup has no remote sync banner during ${stage}`, async () => {
    const ready = stage === "complete";
    const f = await fixture(true, undefined, {}, {
      count: ready ? 18 : 4,
      ready,
      id: "mass-v3",
      creating: stage === "creating",
      resetting: stage === "resetting",
    }, undefined, "pending");
    assert.ok(f.document.getElementById("agent-sync") === null);
    assert.equal((f.document.getElementById("run") as HTMLButtonElement).disabled, !ready);
  });

test("optional integration checks remain separate while core setup passes", async () => {
  const f = await fixture(true, undefined, {}, undefined, (name) =>
    name === "selfTest"
      ? {
          ok: true,
          value: {
            ok: true,
            sampleReady: true,
            checks: [{ name: "SQL storage", ok: true, message: "Ready." }],
            reference: passedReference,
            optional: [
              {
                name: "Native Rovo",
                ok: false,
                message:
                  "Not checked here. Use Lab.",
              },
              {
                name: "MCP",
                ok: false,
                checked: false,
                message: "Not checked here. Use Lab.",
              },
            ],
          },
        }
      : undefined,
  );
  f.button.click();
  await f.settled();
  const integrations = f.document.getElementById("optional-results")!;
  assert.equal(f.results.children.length, 2);
  assert.equal(integrations.children.length, 2);
  assert.equal(integrations.hidden, false);
  assert.match(integrations.textContent!, /Native Rovo/);
  assert.match(integrations.textContent!, /MCP: not checked/);
  assert.match(f.status.textContent!, /Core setup self-test passed/);
  f.document
    .getElementById("project")!
    .dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal(integrations.hidden, true);
  assert.equal(integrations.children.length, 0);
});

test("reloading an interrupted sample resumes its persisted choice before any records exist", async () => {
  const sample = { count: 0, ready: false, id: "mass-v2", creating: true, operation: SAMPLE_GENERATION };
  const payloads: unknown[] = [];
  const f = await fixture(true, undefined, {}, sample, (name, payload) => {
    if (name !== "createSample") return undefined;
    payloads.push(payload);
    sample.count = 13;
    sample.ready = true;
    sample.creating = false;
    return {
      ok: true,
      value: { done: true, message: "Resumed sample ready." },
    };
  });
  assert.deepEqual(structuredClone(payloads), [{ operation: SAMPLE_GENERATION }]);
  assert.match(f.status.textContent!, /Resumed sample ready/);
  assert.equal(
    (f.document.getElementById("sample-choice") as HTMLSelectElement).value,
    "mass-v2",
  );
});

test("cold SQL preparation advances separately from bootstrap and then loads settings", async () => {
  let ready = false;
  const f = await fixture(true, undefined, {}, undefined, (name) => {
    if (name === "bootstrap" && !ready)
      return {
        ok: false,
        pending: "storage",
        error: "Preparing lab storage. 8 of 18 ready.",
      };
    if (name === "prepareStorage") {
      ready = true;
      return { ok: true, value: {} };
    }
    return undefined;
  });
  assert.equal(f.calls.filter((name) => name === "prepareStorage").length, 1);
  assert.equal(f.calls.filter((name) => name === "bootstrap").length, 2);
  assert.equal(f.document.getElementById("problem")!.hidden, true);
  assert.equal(
    (f.document.getElementById("settings-fields") as HTMLFieldSetElement)
      .disabled,
    false,
  );
  assert.deepEqual(f.delays, [3000]);
});

test("SQL preparation reports each pending batch and retries a failed batch only on Retry", async () => {
  let ready = false;
  let attempts = 0;
  let failed = true;
  const f = await fixture(true, undefined, {}, undefined, (name) => {
    if (name === "bootstrap" && !ready)
      return {
        ok: false,
        pending: "storage",
        error: "Preparing lab storage. 8 of 18 ready.",
      };
    if (name === "prepareStorage") {
      attempts++;
      if (attempts === 1)
        return {
          ok: false,
          pending: "storage",
          error: "Preparing lab storage. 16 of 18 ready.",
        };
      if (failed)
        return { ok: false, error: "Storage is provisioning. Choose Retry." };
      ready = true;
      return { ok: true, value: {} };
    }
    return undefined;
  });
  assert.equal(attempts, 2);
  assert.equal(f.document.getElementById("problem")!.hidden, false);
  assert.match(
    f.document.getElementById("error")!.textContent!,
    /Storage is provisioning/,
  );
  assert.equal(
    (f.document.getElementById("settings-fields") as HTMLFieldSetElement)
      .disabled,
    true,
  );
  assert.deepEqual(f.delays, [3000, 3000]);
  failed = false;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(attempts, 3);
  assert.equal(f.document.getElementById("problem")!.hidden, true);
  assert.equal(
    (f.document.getElementById("settings-fields") as HTMLFieldSetElement)
      .disabled,
    false,
  );
});

test("a deleted pre-reset sample with zero visible records allows typed confirmation", async () => {
  const generation = "a".repeat(64);
  const sample = { count: 0, ready: false, id: "mass-v2", generation, resetRequired: true };
  const f = await fixture(true, undefined, {}, sample, (name, payload) => {
    if (name !== "resetSample") return undefined;
    assert.equal(JSON.stringify(payload), JSON.stringify({ confirmation: "RESET", generation }));
    sample.resetRequired = false;
    return { ok: true, value: { done: true, message: "Reset completed." } };
  });
  assert.equal((f.document.getElementById("create") as HTMLButtonElement).disabled, true);
  const confirmation = f.document.getElementById("confirmation") as HTMLInputElement;
  assert.equal(confirmation.disabled, false);
  confirmation.value = "RESET";
  confirmation.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  const reset = f.document.getElementById("reset") as HTMLButtonElement;
  assert.equal(reset.disabled, false);
  reset.click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "resetSample").length, 1);
  assert.match(f.status.textContent!, /Reset completed/);
});

test("an interrupted reset with no remaining records stays recoverable and never starts Create", async () => {
  const sample = {
    count: 0,
    ready: false,
    id: "mass-v2",
    creating: true,
    resetting: true,
  };
  const f = await fixture(true, undefined, {}, sample, (name) => {
    if (name !== "resetSample") return undefined;
    sample.creating = false;
    sample.resetting = false;
    return { ok: true, value: { done: true, message: "Reset completed." } };
  });
  assert.equal(f.calls.includes("createSample"), false);
  assert.equal(
    (f.document.getElementById("create") as HTMLButtonElement).disabled,
    true,
  );
  assert.equal(
    (f.document.getElementById("run") as HTMLButtonElement).disabled,
    true,
  );
  assert.match(
    f.document.getElementById("sample-state")!.textContent!,
    /Reset sample lab resumes/,
  );
  const confirmation = f.document.getElementById(
    "confirmation",
  ) as HTMLInputElement;
  assert.equal(confirmation.disabled, false);
  confirmation.value = "RESET";
  confirmation.dispatchEvent(
    new f.dom.window.Event("input", { bubbles: true }),
  );
  const reset = f.document.getElementById("reset") as HTMLButtonElement;
  assert.equal(reset.disabled, false);
  reset.click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "resetSample").length, 1);
  assert.match(f.status.textContent!, /Reset completed/);
  assert.equal(
    (f.document.getElementById("create") as HTMLButtonElement).disabled,
    false,
  );
});

test("a failed persisted Create with zero records keeps its choice and offers confirmed Reset", async () => {
  const sample = { count: 0, ready: false, id: "mass-v2", creating: true, operation: SAMPLE_GENERATION };
  const f = await fixture(true, undefined, {}, sample, (name) =>
    name === "createSample"
      ? { ok: false, error: "Jira work item creation is unavailable. Retry." }
      : undefined,
  );
  assert.equal(f.calls.filter((name) => name === "createSample").length, 1);
  const choice = f.document.getElementById(
    "sample-choice",
  ) as HTMLSelectElement;
  assert.equal(choice.disabled, true);
  assert.equal(choice.value, "mass-v2");
  const confirmation = f.document.getElementById(
    "confirmation",
  ) as HTMLInputElement;
  assert.equal(confirmation.disabled, false);
  confirmation.value = "RESET";
  confirmation.dispatchEvent(
    new f.dom.window.Event("input", { bubbles: true }),
  );
  assert.equal(
    (f.document.getElementById("reset") as HTMLButtonElement).disabled,
    false,
  );
});

test("an interrupted mass-v3 sample resumes using its saved operation", async () => {
  const sample = { count: 4, ready: false, id: "mass-v3", creating: true, operation: SAMPLE_GENERATION };
  const payloads: unknown[] = [];
  const f = await fixture(true, undefined, {}, sample, (name, payload) => {
    if (name !== "createSample") return undefined;
    payloads.push(payload);
    sample.creating = false;
    sample.ready = true;
    return {
      ok: true,
      value: { done: true, message: "Saved sample resumed." },
    };
  });
  assert.deepEqual(structuredClone(payloads), [{ operation: SAMPLE_GENERATION, pauseAfterEvidence: true }]);
  assert.equal(
    (f.document.getElementById("sample-choice") as HTMLSelectElement).value,
    "mass-v3",
  );
  assert.match(f.status.textContent!, /Saved sample resumed/);
});

test("SQL preparation that makes no progress yields to manual Retry", async () => {
  let ready = false;
  const f = await fixture(true, undefined, {}, undefined, (name) => {
    if (["bootstrap", "prepareStorage"].includes(name) && !ready)
      return {
        ok: false,
        pending: "storage",
        error: "Preparing lab storage. 0 of 18 ready. Retry shortly.",
      };
    if (name === "prepareStorage") return { ok: true, value: {} };
    return undefined;
  });
  assert.equal(f.calls.filter((name) => name === "prepareStorage").length, 3);
  assert.equal(f.document.getElementById("problem")!.hidden, false);
  assert.match(
    f.document.getElementById("error")!.textContent!,
    /Retry shortly/,
  );
  assert.equal(
    (f.document.getElementById("retry") as HTMLButtonElement).disabled,
    false,
  );
  ready = true;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(f.document.getElementById("problem")!.hidden, true);
});

test("cooldown StoragePendingError with retryAfterSeconds waits cleanly without triggering #problem while non-cooldown stalls still abort at unchanged === 3", async () => {
  let ready = false;
  let prepareCalls = 0;
  const f = await fixture(true, undefined, {}, undefined, (name) => {
    if (name === "bootstrap" && !ready)
      return {
        ok: false,
        pending: "storage",
        error: "Preparing lab storage for first use: 16 of 22 steps are ready.",
      };
    if (name === "prepareStorage" && !ready) {
      prepareCalls++;
      if (prepareCalls <= 4)
        return {
          ok: false,
          pending: "storage",
          error: "Preparing lab storage for first use: 20 of 22 steps are ready. Forge SQL DDL cooldown active (2 s).",
          retryAfterSeconds: 2,
        };
      ready = true;
      return { ok: true, value: {} };
    }
    return undefined;
  });
  assert.equal(prepareCalls, 5);
  assert.equal(f.document.getElementById("problem")!.hidden, true);
  assert.equal(
    (f.document.getElementById("settings-fields") as HTMLFieldSetElement).disabled,
    false,
  );
  assert.deepEqual(f.delays, [3000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);

  // Non-cooldown stall without retryAfterSeconds still aborts at unchanged === 3.
  let stalledReady = false;
  const stalled = await fixture(true, undefined, {}, undefined, (name) => {
    if (["bootstrap", "prepareStorage"].includes(name) && !stalledReady)
      return {
        ok: false,
        pending: "storage",
        error: "Preparing lab storage for first use: 8 of 22 steps are ready.",
      };
    if (name === "prepareStorage") return { ok: true, value: {} };
    return undefined;
  });
  assert.equal(stalled.calls.filter((name) => name === "prepareStorage").length, 3);
  assert.equal(stalled.document.getElementById("problem")!.hidden, false);
  stalledReady = true;
  (stalled.document.getElementById("retry") as HTMLButtonElement).click();
  await stalled.settled();
  assert.equal(stalled.document.getElementById("problem")!.hidden, true);
});

test("admin wait loop caps 11 consecutive cooldowns and alternating cooldown/no-progress loops", async () => {
  // 11 consecutive cooldown replies abort into #problem.
  let consecutiveCalls = 0;
  const consecutive = await fixture(true, undefined, {}, undefined, (name) => {
    if (name === "bootstrap")
      return { ok: false, pending: "storage", error: "Preparing lab storage for first use: 16 of 22 steps are ready." };
    if (name === "prepareStorage") {
      consecutiveCalls++;
      return {
        ok: false,
        pending: "storage",
        error: "Preparing lab storage for first use: 20 of 22 steps are ready. Forge SQL DDL cooldown active (2 s).",
        retryAfterSeconds: 2,
      };
    }
    return undefined;
  });
  assert.equal(consecutiveCalls, 11);
  assert.equal(consecutive.document.getElementById("problem")!.hidden, false);

  // Alternating cooldown and no-progress replies without step advancement must abort at unchanged === 3.
  let altCalls = 0;
  const alternatingStall = await fixture(true, undefined, {}, undefined, (name) => {
    if (name === "bootstrap")
      return { ok: false, pending: "storage", error: "Preparing lab storage for first use: 16 of 22 steps are ready." };
    if (name === "prepareStorage") {
      altCalls++;
      assert.ok(altCalls <= 25, "Alternating cooldown and no-progress replies looped past upper bound");
      return altCalls % 2 === 1
        ? {
            ok: false,
            pending: "storage",
            error: "Preparing lab storage for first use: 20 of 22 steps are ready. Forge SQL DDL cooldown active (2 s).",
            retryAfterSeconds: 2,
          }
        : {
            ok: false,
            pending: "storage",
            error: "Preparing lab storage for first use: 20 of 22 steps are ready.",
          };
    }
    return undefined;
  });
  assert.equal(altCalls, 6);
  assert.equal(alternatingStall.document.getElementById("problem")!.hidden, false);

  // Alternating cooldown and advancing progress must still abort once total cooldowns exceed 10.
  let advCalls = 0;
  const alternatingAdvance = await fixture(true, undefined, {}, undefined, (name) => {
    if (name === "bootstrap")
      return { ok: false, pending: "storage", error: "Preparing lab storage for first use: 0 of 26 steps are ready." };
    if (name === "prepareStorage") {
      advCalls++;
      assert.ok(advCalls <= 25, "Alternating cooldown and advancing replies looped past total cooldown cap");
      return advCalls % 2 === 1
        ? {
            ok: false,
            pending: "storage",
            error: `Preparing lab storage for first use: ${advCalls} of 26 steps are ready. Forge SQL DDL cooldown active (2 s).`,
            retryAfterSeconds: 2,
          }
        : {
            ok: false,
            pending: "storage",
            error: `Preparing lab storage for first use: ${advCalls} of 26 steps are ready.`,
          };
    }
    return undefined;
  });
  assert.equal(advCalls, 21);
  assert.equal(alternatingAdvance.document.getElementById("problem")!.hidden, false);
});

const RAIL_RESOLVERS = ["saveSettings", "createSample", "installReleaseGate", "verifyReleaseGate"];
function rail(f: Awaited<ReturnType<typeof fixture>>) {
  return {
    prepare: f.document.getElementById("prepare-walkthrough") as HTMLButtonElement,
    states: () =>
      [...f.document.querySelectorAll("#setup-rail > li")].map(
        (step) => step.querySelector(".rail-state")!.textContent,
      ),
    resolvers: () => f.calls.filter((name) => RAIL_RESOLVERS.includes(name)),
    protection: () => f.document.getElementById("gate-protection")!.textContent!,
    error: () => f.document.getElementById("error")!.textContent!,
    openFailure: f.document.getElementById("open-failure") as HTMLButtonElement,
  };
}
async function chooseSpace(f: Awaited<ReturnType<typeof fixture>>, id: string) {
  const project = f.document.getElementById("project") as HTMLSelectElement;
  project.value = id;
  project.dispatchEvent(new f.dom.window.Event("change", { bubbles: true }));
  await f.settled();
}
const verifiedReply = {
  ok: true,
  value: {
    verified: true,
    message: "Workflow protection verified. Recorded Jira refusal on transition 31. Status stayed Held.",
  },
};

test("setup rail shows a draft workflow refusal before saving settings or creating the sample", async () => {
  const message = 'Workflow "Fictional workflow" is shared with another space. Associate an editable copy with this space.';
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name, payload) => {
    if (name !== "preflightWorkflow") return;
    assert.partialDeepStrictEqual(structuredClone(payload), {
      projectId: "5", issueTypeId: "2", releaseStatus: "Dispatch",
      additionalReleaseStatuses: ["Released"],
    });
    return { ok: true, value: { compatible: false, message } };
  });
  const r = rail(f);
  await chooseSpace(f, "5");
  (f.document.getElementById("release-status") as HTMLInputElement).value = "Dispatch";
  (f.document.getElementById("additional-release-statuses") as HTMLTextAreaElement).value = "Released";
  (f.document.getElementById("check-workflow") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(r.error(), message);
  assert.deepEqual(r.resolvers(), []);
  r.prepare.click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "preflightWorkflow").length, 2);
  assert.deepEqual(r.resolvers(), []);
  assert.equal(r.error(), message);
  assert.deepEqual(r.states(), [`Stopped: ${message}`, "Not started", "Not started", "Not started"]);
});

test("setup rail refuses to start when no software space is explicitly selected", async () => {
  const saved: Record<string, string> = {};
  const f = await fixture(false, undefined, saved, { count: 0, ready: false }, (name) => {
    if (name === "saveSettings") {
      saved.projectId = "5";
      return { ok: true, value: { message: "Settings saved." } };
    }
    if (name === "createSample") return { ok: false, error: "Stop after save." };
  });
  const r = rail(f);
  const project = f.document.getElementById("project") as HTMLSelectElement;
  assert.equal(project.value, "");
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
  assert.equal(r.prepare.disabled, false);
  r.prepare.click();
  await f.settled();
  assert.equal(project.value, "");
  assert.deepEqual(r.resolvers(), []);
  assert.deepEqual(f.calls, ["bootstrap"]);
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
  project.removeAttribute("required");
  r.prepare.click();
  await f.settled();
  assert.deepEqual(r.resolvers(), [], "an unselected space is refused even without the required attribute");
  project.setAttribute("required", "");
  await chooseSpace(f, "5");
  const issueType = f.document.getElementById("issue-type") as HTMLSelectElement;
  issueType.value = "";
  r.prepare.click();
  await f.settled();
  assert.deepEqual(r.resolvers(), [], "an invalid settings form is refused");
  issueType.value = "2";
  r.prepare.click();
  await f.settled();
  assert.deepEqual(r.resolvers(), ["saveSettings", "createSample"]);
});

test("setup rail chains saveSettings, full mass-v3 createSample without pauseAfterEvidence, installReleaseGate, and verifyReleaseGate and focuses Open failed calibration", async () => {
  const saved: Record<string, string> = {};
  const sample = { count: 0, ready: false, optionalSetup: false, id: "mass-v3", generation: "" };
  let phases = 0;
  const f = await fixture(false, undefined, saved, sample, (name, payload) => {
    if (name === "saveSettings") {
      assert.equal((payload as { projectId: string }).projectId, "5");
      assert.equal((payload as { issueTypeId: string }).issueTypeId, "2");
      assert.equal((payload as { settingsVersion: unknown }).settingsVersion, null);
      saved.projectId = "5";
      saved.releaseStatus = (payload as { releaseStatus: string }).releaseStatus;
      return { ok: true, value: { message: "Settings saved." } };
    }
    if (name === "createSample") {
      phases++;
      if (phases === 1) {
        assert.deepEqual({ ...(payload as object) }, { sample: "mass-v3", projectId: "5" });
        return { ok: true, value: { done: false, operation: SAMPLE_GENERATION, message: "Created 9 records." } };
      }
      assert.deepEqual({ ...(payload as object) }, { operation: SAMPLE_GENERATION });
      Object.assign(sample, { count: 18, ready: true, optionalSetup: false, generation: SAMPLE_GENERATION });
      return { ok: true, value: { done: true, message: "Sample ready." } };
    }
    if (name === "installReleaseGate")
      return { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate configured on 1 transition." } };
    if (name === "verifyReleaseGate") {
      assert.deepEqual({ ...(payload as object) }, {
        generation: SAMPLE_GENERATION, projectId: "5", issueTypeId: "2", releaseStatus: "Done",
      });
      return verifiedReply;
    }
  });
  const r = rail(f);
  await chooseSpace(f, "5");
  r.prepare.click();
  await f.settled();
  assert.deepEqual(r.resolvers(), [
    "saveSettings", "createSample", "createSample", "installReleaseGate", "verifyReleaseGate",
  ]);
  assert.equal(f.document.getElementById("problem")!.hidden, true, r.error());
  assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
  assert.match(r.protection(), /^Workflow protection verified\. Recorded Jira refusal/);
  assert.equal(r.openFailure.hidden, false);
  assert.equal(r.openFailure.textContent, "Open failed calibration DEMO-4");
  assert.equal(f.status.textContent, "Guided setup ready. Open the failed calibration to begin.");
  assert.equal(r.prepare.textContent!.trim(), "Run guided setup");
  assert.ok(f.document.activeElement === r.openFailure);
  f.document.getElementById("project")!.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
});

for (const [label, install, verify] of [
  ["shared workflow", {
    installed: false,
    transitionCount: 0,
    message: "The workflow is shared with another space or its exclusive use could not be verified. Nothing was changed.",
  }, undefined],
  ["read-only workflow", {
    installed: false,
    transitionCount: 0,
    message: "This workflow is read-only. Ask a Jira administrator to copy it to an editable workflow.",
  }, undefined],
  ["install reply without an installed flag", { message: "Release gate checked." }, undefined],
  ["unverified refusal", { installed: true, transitionCount: 1, message: "Release gate configured on 1 transition." }, {
    verified: false,
    message: "Workflow protection is unverified. Jira allowed the transition request.",
  }],
] as const)
  test(`setup rail halts fail-closed on shared/read-only workflow guidance without running verifyReleaseGate or claiming verified protection (${label})`, async () => {
    const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION }, (name) => {
      if (name === "installReleaseGate") return { ok: true, value: install };
      if (name === "verifyReleaseGate") return { ok: true, value: verify };
    });
    const r = rail(f);
    r.prepare.click();
    await f.settled();
    assert.deepEqual(r.resolvers(), verify ? ["installReleaseGate", "verifyReleaseGate"] : ["installReleaseGate"]);
    assert.equal(f.document.getElementById("problem")!.hidden, false);
    if ("installed" in install) {
      assert.match(r.error(), new RegExp(`^${(verify ?? install).message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.match(r.protection(), /unverified/);
    } else {
      assert.equal(r.error(), "Forge did not confirm this action. Refresh to see whether it finished before trying again.");
      assert.match(r.protection(), /Run Self-test to check workflow protection/);
    }
    assert.doesNotMatch(r.protection(), /Workflow protection verified/);
    assert.deepEqual(r.states(), verify
      ? ["Done", "Done", "Done", "Stopped"]
      : ["Done", "Done", "Stopped", "Not started"]);
    assert.ok(f.document.activeElement !== r.openFailure);
  });

test("setup rail resumes cleanly when sample evidence exists with optionalSetup pending", async () => {
  const sample = { count: 18, ready: true, optionalSetup: true, id: "mass-v3", generation: SAMPLE_GENERATION };
  let phases = 0;
  const f = await fixture(true, undefined, {}, sample, (name, payload) => {
    if (name === "createSample") {
      phases++;
      assert.deepEqual({ ...(payload as object) }, { operation: SAMPLE_GENERATION, optionalSetup: true });
      if (phases === 1)
        return { ok: true, value: { done: false, operation: SAMPLE_GENERATION, message: "Bound the hold." } };
      sample.optionalSetup = false;
      return { ok: true, value: { done: true, message: "Optional sample setup complete." } };
    }
    if (name === "installReleaseGate")
      return { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate configured on 1 transition." } };
    if (name === "verifyReleaseGate") {
      assert.equal((payload as { generation: string }).generation, SAMPLE_GENERATION);
      return verifiedReply;
    }
  });
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails"]);
  const r = rail(f);
  r.prepare.click();
  await f.settled();
  assert.deepEqual(r.resolvers(), ["createSample", "createSample", "installReleaseGate", "verifyReleaseGate"]);
  assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
  assert.ok(f.document.activeElement === r.openFailure);
});

for (const failing of RAIL_RESOLVERS)
  test(`setup rail aborts immediately on non-admin error replies from any resolver step (${failing})`, async () => {
    const saved: Record<string, string> = {};
    const sample = { count: 0, ready: false, optionalSetup: false, id: "mass-v3", generation: "" };
    const f = await fixture(false, undefined, saved, sample, (name) => {
      if (name === failing)
        return { ok: false, error: "Jira administrator permission is required." };
      if (name === "saveSettings") {
        saved.projectId = "5";
        return { ok: true, value: { message: "Settings saved." } };
      }
      if (name === "createSample") {
        Object.assign(sample, { count: 18, ready: true, generation: SAMPLE_GENERATION });
        return { ok: true, value: { done: true, message: "Sample ready." } };
      }
      if (name === "installReleaseGate")
        return { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate configured on 1 transition." } };
      if (name === "verifyReleaseGate") return verifiedReply;
    });
    const r = rail(f);
    await chooseSpace(f, "5");
    r.prepare.click();
    await f.settled();
    const index = RAIL_RESOLVERS.indexOf(failing);
    assert.deepEqual(r.resolvers(), RAIL_RESOLVERS.slice(0, index + 1));
    assert.equal(r.error(), "Jira administrator permission is required.");
    assert.equal(r.states()[index], "Stopped");
    assert.deepEqual(r.states().slice(index + 1), RAIL_RESOLVERS.slice(index + 1).map(() => "Not started"));
    assert.doesNotMatch(r.protection(), /Workflow protection verified/);
    assert.ok(f.document.activeElement !== r.openFailure);
  });

test("setup rail Retry after an attempted verification only reloads setup", async () => {
  const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION }, (name) => {
    if (name === "installReleaseGate")
      return { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate configured on 1 transition." } };
    if (name === "verifyReleaseGate")
      return { ok: false, error: "Transition outcome unavailable. Inspect the fictional lot." };
  });
  const r = rail(f);
  r.prepare.click();
  await f.settled();
  assert.equal(r.error(), "Transition outcome unavailable. Inspect the fictional lot.");
  const bootstraps = f.calls.filter((name) => name === "bootstrap").length;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.deepEqual(r.resolvers(), ["installReleaseGate", "verifyReleaseGate"]);
  assert.equal(f.calls.filter((name) => name === "bootstrap").length, bootstraps + 1);
  assert.doesNotMatch(r.protection(), /Workflow protection verified/);
  assert.ok(f.document.activeElement !== r.openFailure);
});

test("dark-mode Reset hover stays above 7:1, press stays above AA, and both use separate rules", async () => {
  const css = await readFile("static/admin.css", "utf8");
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  const blocks = [
    css.match(/html\[data-color-mode="dark"\] \{([^}]*)\}/)![1],
    css.match(/html:not\(\[data-color-mode\]\) \{([^}]*)\}/)![1],
  ];
  for (const block of blocks) {
    const text = block.match(/--danger-hover: (#[0-9a-f]{6});/)![1];
    const surface = block.match(/--danger-hover-surface: (#[0-9a-f]{6});/)![1];
    const pressed = block.match(/--danger-hover-pressed: (#[0-9a-f]{6});/)![1];
    assert.ok(ratio(text, surface) >= 7, `${text} on ${surface}`);
    assert.ok(ratio(text, pressed) >= 4.5, `${text} on ${pressed}`);
  }
  assert.match(css, /button\.danger:hover \{\s*background: var\(--ds-background-danger-hovered, var\(--danger-hover-surface\)\);\s*color: var\(--ds-text-danger-bolder, var\(--danger-hover\)\);\s*\}/);
  assert.match(css, /button\.danger:active \{\s*background: var\(--ds-background-danger-pressed, var\(--danger-hover-pressed\)\);\s*color: var\(--ds-text-danger-bolder, var\(--danger-hover\)\);\s*\}/);
  assert.doesNotMatch(css, /button\.danger:hover,\s*button\.danger:active/);
});

test("Configure disclosure toggles meet the 24 px target above 480 px and preview tables stay in the scroll wrapper", async () => {
  const css = await readFile("static/admin.css", "utf8");
  const summary = css.match(/\nsummary \{([^}]*)\}/);
  assert.ok(summary, "missing base summary rule");
  const minHeight = summary[1].match(/min-height:\s*(\d+)px/);
  assert.ok(minHeight && Number(minHeight[1]) >= 24, "disclosure toggles need a 24 px minimum target above 480 px");
  const narrow = css.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/);
  assert.ok(narrow && /summary\s*\{[^}]*min-height:\s*44px/.test(narrow[1]), "narrow screens keep the 44 px summary target");
  const scroll = css.match(/\.table-scroll\s*\{([^}]*)\}/);
  assert.ok(scroll && /overflow-x:\s*auto/.test(scroll[1]), "missing .table-scroll overflow wrapper");
  const lotsCells = css.match(/\.lots-table th,\s*\n?\.lots-table td\s*\{([^}]*)\}/);
  assert.ok(lotsCells && /overflow-wrap:\s*normal/.test(lotsCells[1]), "lots table cells must not inherit anywhere wrapping and break words mid-letter");
  const lotsHash = css.match(/\.lots-table \.hash\s*\{([^}]*)\}/);
  assert.ok(lotsHash && /overflow-wrap:\s*anywhere/.test(lotsHash[1]), "evidence hashes inside the lots table still wrap anywhere");
  assert.ok(css.indexOf(".lots-table .hash") > css.indexOf(".lots-table td {", css.indexOf(".lots-table th,")), "the hash rule comes after the lots table cell rule");
  const f = await fixture(true, undefined, {}, { count: 16, ready: true, id: "mass-v3" });
  (f.document.getElementById("preview-investigation-button") as HTMLButtonElement).click();
  await f.settled();
  const lots = f.document.querySelector("#preview-lots")!;
  assert.ok(lots.parentElement!.classList.contains("table-scroll"), "the preview lots table sits in the scroll wrapper");
  (f.document.getElementById("preview-correction-toggle") as HTMLButtonElement).click();
  const comparison = f.document.querySelector("#preview-correction-table")!;
  assert.ok(comparison.parentElement!.classList.contains("table-scroll"), "the comparison table sits in the scroll wrapper");
});

test("setup rail Done steps clear when another action withdraws the protection receipt", async () => {
  const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION }, (name) => {
    if (name === "installReleaseGate")
      return { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate configured on 1 transition." } };
    if (name === "verifyReleaseGate") return verifiedReply;
  });
  const r = rail(f);
  r.prepare.click();
  await f.settled();
  assert.deepEqual(r.states(), ["Done", "Done", "Done", "Done"]);
  (f.document.getElementById("install-gate") as HTMLButtonElement).click();
  await f.settled();
  assert.doesNotMatch(r.protection(), /Workflow protection verified/);
  assert.deepEqual(r.states(), ["Not started", "Not started", "Not started", "Not started"]);
});

function settingsPayloads(f: Awaited<ReturnType<typeof fixture>>, payloads: unknown[]) {
  const field = <T extends HTMLElement>(id: string) => f.document.getElementById(id) as T;
  return {
    additional: field<HTMLTextAreaElement>("additional-release-statuses"),
    group: field<HTMLInputElement>("approver-group"),
    refusal: field<HTMLTextAreaElement>("refusal-statuses"),
    release: field<HTMLInputElement>("release-status"),
    form: field<HTMLFormElement>("settings-form"),
    edit(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
      element.value = value;
      element.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
    },
    async save() {
      field<HTMLButtonElement>("save").click();
      await f.settled();
      return payloads.at(-1) as Record<string, unknown> | undefined;
    },
  };
}

test("persists additionalReleaseStatuses, approverGroup, and refusalStatuses in saveSettings without breaking blank defaults", async () => {
  const saved: Record<string, unknown> = {};
  const payloads: unknown[] = [];
  const f = await fixture(true, undefined, saved, { count: 0, ready: false }, (name, payload) => {
    if (name !== "saveSettings") return;
    payloads.push(structuredClone(payload));
    const { projectId: _p, issueTypeId: _i, linkTypeId: _l, settingsVersion: _v, ...rest } = payload as Record<string, unknown>;
    for (const key of ["additionalReleaseStatuses", "approverGroup", "refusalStatuses"]) delete saved[key];
    Object.assign(saved, rest);
    return { ok: true, value: { message: "Settings saved." } };
  });
  const s = settingsPayloads(f, payloads);
  for (const [element, label] of [
    [s.additional, /Additional release statuses \(optional\)/],
    [s.group, /QA approver group \(optional\)/],
    [s.refusal, /Extra fit-for-use refusal statuses \(optional\)/],
  ] as const) {
    assert.equal(element.value, "");
    assert.match(f.document.querySelector(`label[for="${element.id}"]`)!.textContent!, label);
    assert.ok(f.document.getElementById(element.getAttribute("aria-describedby")!)!.textContent!.trim());
  }
  const help = (id: string) => f.document.getElementById(id)!.textContent!.replace(/\s+/g, " ");
  assert.match(help("approver-group-help"), /group name, not its ID.*Case and surrounding spaces are ignored.*misspelled name refuses every approval.*Leave blank.*Membership is not re-checked after approval.*saved onset whose approval group differs.*unnarrowed suspect window.*Clearing the QA group also makes an onset approved under a group stop narrowing the suspect window.*after the onset is proposed again and a different person approves it \(a member of the current QA group when one is set\)/i);
  assert.match(help("additional-release-help"), /install the release gate again/);
  assert.match(help("refusal-statuses-help"), /fit-for-use check.*release gate is unchanged/);
  assert.match(help("revision-note"), /outstanding release approval becomes stale/);

  s.edit(s.group, "   ");
  assert.deepEqual(await s.save(), {
    projectId: "1", issueTypeId: "2", linkTypeId: "3", policy: "step", writeBack: "system", releaseStatus: "Released",
    settingsVersion: "a".repeat(64),
  }, "blank optional settings send only the required fields and version");

  s.edit(s.additional, "Shipped\r\n\n  Quarantine release  \n");
  s.edit(s.group, " QA Leads ");
  s.edit(s.refusal, "Bench hold\nScrapped\n");
  const filled = await s.save();
  assert.deepEqual(filled!.additionalReleaseStatuses, ["Shipped", "Quarantine release"]);
  assert.equal(filled!.approverGroup, "QA Leads");
  assert.deepEqual(filled!.refusalStatuses, ["Bench hold", "Scrapped"]);
  assert.equal(s.additional.value, "Shipped\nQuarantine release", "the saved list is restored after the reload");
  assert.equal(s.group.value, "QA Leads");

  // An unrelated edit must resend every saved guard, or the next save would drop a guarded status.
  (f.document.getElementById("policy") as HTMLSelectElement).value = "linear";
  f.document.getElementById("policy")!.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  const resent = await s.save();
  assert.deepEqual(resent!.additionalReleaseStatuses, ["Shipped", "Quarantine release"]);
  assert.equal(resent!.approverGroup, "QA Leads");
  assert.deepEqual(resent!.refusalStatuses, ["Bench hold", "Scrapped"]);

  s.edit(s.group, "");
  s.edit(s.additional, "");
  const cleared = await s.save();
  assert.equal("approverGroup" in cleared!, false, "a cleared group is omitted, never sent blank");
  assert.equal("additionalReleaseStatuses" in cleared!, false);
  assert.deepEqual(cleared!.refusalStatuses, ["Bench hold", "Scrapped"]);
});

test("stale settings show Reload from both save entry points and do not resubmit the draft", async () => {
  for (const buttonId of ["save", "prepare-walkthrough"]) {
    const stale = "a".repeat(64);
    const current = "b".repeat(64);
    const message = "Settings changed in another tab. Reload before saving.";
    const saved: Record<string, unknown> = {};
    const extra = { settingsVersion: stale };
    const payloads: unknown[] = [];
    const f = await fixture(true, undefined, saved, { count: 16, ready: true, id: "mass-v3" }, (name, payload) => {
      if (name !== "saveSettings") return;
      payloads.push(structuredClone(payload));
      return (payload as { settingsVersion: string }).settingsVersion === current
        ? { ok: true, value: { message: "Settings saved." } }
        : { ok: false, error: message };
    }, undefined, extra);
    const s = settingsPayloads(f, payloads);
    Object.assign(saved, { additionalReleaseStatuses: ["Shipped"], approverGroup: "QA" });
    extra.settingsVersion = current;
    s.edit(s.group, "Local draft");
    const advanced = f.document.querySelector<HTMLDetailsElement>("#advanced-settings");
    if (advanced) advanced.open = false;
    (f.document.getElementById(buttonId) as HTMLButtonElement).click();
    await f.settled();
    assert.equal(f.document.getElementById("error")!.textContent, message);
    assert.equal((payloads[0] as { settingsVersion: string }).settingsVersion, stale);
    assert.equal(s.group.value, "Local draft");
    assert.deepEqual(rail(f).resolvers(), ["saveSettings"]);

    const reload = f.document.getElementById("retry") as HTMLButtonElement;
    assert.equal(reload.textContent, "Reload");
    reload.click();
    await f.settled();
    assert.equal(payloads.length, 1, "Reload does not save or resume the walkthrough");
    assert.equal(advanced?.open, true, "Reload reveals the current saved advanced settings");
    assert.equal(s.group.value, "QA");
    assert.equal(s.additional.value, "Shipped");
    assert.ok(f.document.activeElement?.id === "save");
    const fresh = await s.save();
    assert.equal(fresh!.settingsVersion, current);
    assert.equal(fresh!.approverGroup, "QA");
    assert.deepEqual(fresh!.additionalReleaseStatuses, ["Shipped"]);
  }
});

test("Configure keeps Release status and the revision warning available when advanced settings are closed", async () => {
  const f = await fixture(false);
  const advanced = f.document.querySelector<HTMLDetailsElement>("#advanced-settings");
  assert.ok(advanced);
  assert.equal(advanced.open, false);
  for (const id of ["policy", "write-back", "additional-release-statuses", "approver-group", "refusal-statuses"]) {
    assert.equal(f.document.getElementById(id)!.closest("details")?.id, advanced.id);
  }
  for (const id of ["release-status", "revision-note"]) {
    const control = f.document.getElementById(id)!;
    assert.ok(!control.closest("details, [hidden]"));
    advanced.open = true;
    assert.ok(!control.closest("[hidden]"));
    advanced.open = false;
  }
});

test("an invalid hidden status opens Configure and focuses the field before any resolver call", async () => {
  const f = await fixture(true, undefined, { additionalReleaseStatuses: ["Shipped"] },
    { count: 18, ready: true, id: "mass-v3" });
  const s = settingsPayloads(f, []);
  const advanced = f.document.querySelector<HTMLDetailsElement>("#advanced-settings");
  assert.ok(advanced);
  for (const id of ["save", "check-workflow", "prepare-walkthrough"]) {
    advanced.open = false;
    s.edit(s.release, "Shipped");
    const calls = [...f.calls];
    (f.document.getElementById(id) as HTMLButtonElement).click();
    assert.equal(advanced.open, true, id);
    assert.ok(f.document.activeElement === s.additional, id);
    assert.deepEqual(f.calls, calls, id);
    s.edit(s.release, "Released");
  }

  advanced.open = false;
  s.edit(s.release, "Shipped");
  const type = f.document.getElementById("issue-type") as HTMLSelectElement;
  type.value = "";
  type.focus();
  (f.document.getElementById("prepare-walkthrough") as HTMLButtonElement).click();
  assert.equal(advanced.open, true);
  assert.ok(f.document.activeElement === type, "a later hidden error does not steal focus");
});

for (const [id, resolver] of [
  ["save", "saveSettings"],
  ["check-workflow", "preflightWorkflow"],
  ["prepare-walkthrough", "preflightWorkflow"],
]) {
  test(`Retry after ${id} opens Configure and focuses a newly invalid hidden status without sending requests`, async () => {
    const message = "The action failed. Retry the action.";
    const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3" },
      (name) => name === resolver ? { ok: false, error: message } : undefined);
    const s = settingsPayloads(f, []);
    const advanced = f.document.querySelector<HTMLDetailsElement>("#advanced-settings");
    assert.ok(advanced);
    advanced.open = true;
    s.edit(s.additional, "Shipped");
    advanced.open = false;

    const before = f.calls.length;
    (f.document.getElementById(id) as HTMLButtonElement).click();
    await f.settled();
    assert.deepEqual(f.calls.slice(before), [resolver]);
    assert.equal(f.document.getElementById("error")!.textContent, message);
    assert.equal(advanced.open, false);

    s.edit(s.release, "Shipped");
    const retry = f.document.getElementById("retry") as HTMLButtonElement;
    assert.equal(retry.textContent, "Retry");
    retry.click();
    await f.settled();
    assert.deepEqual(f.calls.slice(before), [resolver]);
    assert.equal(advanced.open, true);
    assert.ok(f.document.activeElement === s.additional);
  });
}

test("guided setup Retry still reloads after uncertain verification when the draft is invalid", async () => {
  const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3" }, (name) => {
    if (name === "installReleaseGate")
      return { ok: true, value: { installed: true, transitionCount: 1, message: "Release gate installed." } };
    if (name === "verifyReleaseGate")
      return { ok: false, error: "Transition outcome unavailable. Inspect the fictional lot." };
  });
  const s = settingsPayloads(f, []);
  const advanced = f.document.querySelector<HTMLDetailsElement>("#advanced-settings");
  assert.ok(advanced);
  (f.document.getElementById("prepare-walkthrough") as HTMLButtonElement).click();
  await f.settled();
  assert.match(f.document.getElementById("error")!.textContent!, /Transition outcome unavailable/);

  advanced.open = true;
  s.edit(s.additional, "Shipped");
  advanced.open = false;
  s.edit(s.release, "Shipped");
  assert.equal(s.additional.validity.valid, false);
  const before = f.calls.length;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.deepEqual(f.calls.slice(before), ["bootstrap"]);
});

test("a saved policy or comment choice opens the Configure disclosure", async () => {
  for (const saved of [{ policy: "linear" }, { writeBack: "none" }]) {
    const f = await fixture(true, undefined, saved);
    const advanced = f.document.querySelector<HTMLDetailsElement>("#advanced-settings");
    assert.ok(advanced);
    assert.equal(advanced.open, true);
    const id = "policy" in saved ? "policy" : "write-back";
    assert.equal((f.document.getElementById(id) as HTMLSelectElement).value, Object.values(saved)[0]);
  }
});

test("saved optional settings are restored into Configure on a fresh load", async () => {
  const f = await fixture(true, undefined, {
    releaseStatus: "Done",
    additionalReleaseStatuses: ["Shipped", "Customer release"],
    approverGroup: "Quality approvers",
    refusalStatuses: ["Bench hold"],
  });
  const s = settingsPayloads(f, []);
  assert.equal(f.document.querySelector<HTMLDetailsElement>("#advanced-settings")?.open, true);
  assert.equal(s.additional.value, "Shipped\nCustomer release");
  assert.equal(s.group.value, "Quality approvers");
  assert.equal(s.refusal.value, "Bench hold");
  assert.equal(s.form.checkValidity(), true);
});

test("invalid optional status lists are refused by both Save settings and the setup rail", async () => {
  const payloads: unknown[] = [];
  const f = await fixture(true, undefined, {}, { count: 16, ready: true, id: "mass-v3" }, (name, payload) => {
    if (name === "saveSettings") {
      payloads.push(payload);
      return { ok: true, value: { message: "Settings saved." } };
    }
    if (name === "createSample") return { ok: false, error: "Stop after save." };
  });
  const s = settingsPayloads(f, payloads);
  const prepare = f.document.getElementById("prepare-walkthrough") as HTMLButtonElement;
  const cases: [HTMLTextAreaElement, string, RegExp][] = [
    [s.additional, "Shipped\nreleased", /not as the release status/],
    [s.additional, "Shipped\nshipped", /List "shipped" once/],
    [s.additional, "x".repeat(256), /255 characters/],
    [s.additional, Array.from({ length: 51 }, (_, i) => `Status ${i}`).join("\n"), /at most 50/],
    [s.refusal, "Bench\thold", /control characters/],
    [s.refusal, "Hold\nHOLD", /List "HOLD" once/],
  ];
  for (const [element, value, message] of cases) {
    s.edit(element, value);
    assert.match(element.validationMessage, message);
    assert.equal(s.form.checkValidity(), false);
    await s.save();
    prepare.click();
    await f.settled();
    assert.deepEqual(payloads, [], `${value.slice(0, 20)} must not be saved`);
    s.edit(element, "");
  }
  assert.equal(s.form.checkValidity(), true);
  s.edit(s.additional, "x".repeat(255));
  assert.equal(s.form.checkValidity(), true);
  s.edit(s.additional, "Shipped");
  (f.document.getElementById("release-status") as HTMLInputElement).value = "shipped";
  f.document.getElementById("release-status")!.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal(s.form.checkValidity(), false, "editing the release status rechecks the additional list");
  (f.document.getElementById("release-status") as HTMLInputElement).value = "Released";
  f.document.getElementById("release-status")!.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  prepare.click();
  await f.settled();
  assert.deepEqual([...(payloads[0] as { additionalReleaseStatuses: string[] }).additionalReleaseStatuses], ["Shipped"]);
});

test("renders legacy lot customer conflicts from bootstrap and resolves via legacyLotCustomer with exact version token", async () => {
  const version = "a".repeat(64);
  const extra: Record<string, unknown> = {
    lotCustomerConflicts: [{ issueId: "31", issueKey: "DEMO-31", lotId: "GP-26Q9" }],
  };
  const requests: unknown[] = [];
  let reviewReply: unknown = {
    ok: true,
    value: {
      projectId: "1", lotId: "GP-26Q9",
      jiraCustomer: '<img src=x onerror="window.injected=true">',
      sqlCustomer: "Fictional Customer B",
      previous: { jiraCustomer: "Fictional Customer A" },
      version,
    },
  };
  let resolveReply: unknown = { ok: true, value: { resolved: true } };
  const f = await fixture(true, undefined, {}, undefined, (name, payload) => {
    if (name !== "legacyLotCustomer") return;
    requests.push(structuredClone(payload));
    const body = payload as { use?: string };
    if (body.use === undefined) return reviewReply;
    if ((resolveReply as { ok: boolean }).ok) extra.lotCustomerConflicts = [];
    return resolveReply;
  }, undefined, extra);
  const section = f.document.getElementById("customer-conflicts")!;
  assert.equal(section.hidden, false);
  assert.match(section.textContent!, /Lot GP-26Q9 \(DEMO-31\)/);
  assert.equal(f.calls.includes("legacyLotCustomer"), false, "customers are never read or resolved on load");
  const review = f.document.querySelector<HTMLButtonElement>("#conflict-list button")!;
  assert.equal(review.getAttribute("aria-label"), "Review customer for lot GP-26Q9");
  review.click();
  await f.settled();
  assert.deepEqual(requests, [{ issueId: "31" }]);
  const terms = [...section.querySelectorAll("dt")].map((term) => term.textContent);
  const values = [...section.querySelectorAll("dd")].map((value) => value.textContent);
  assert.deepEqual(terms, ["Jira value", "Lab record value", "Earlier Jira value"]);
  assert.deepEqual(values, ['<img src=x onerror="window.injected=true">', "Fictional Customer B", "Fictional Customer A"]);
  assert.equal(section.querySelectorAll("img").length, 0);
  assert.equal((f.dom.window as unknown as { injected?: boolean }).injected, undefined);
  const [keepJira, keepSql] = [...section.querySelectorAll<HTMLButtonElement>(".actions button")];
  assert.equal(keepJira.textContent, "Keep Jira value");
  assert.equal(keepSql.textContent, "Keep lab value");
  assert.ok(f.document.activeElement === keepJira);
  assert.equal(requests.length, 1, "reviewing never resolves");

  resolveReply = { ok: false, error: "The lot customer conflict changed. Reload before resolving it." };
  keepSql.click();
  await f.settled();
  assert.deepEqual(requests[1], { issueId: "31", use: "sql", version });
  assert.match(f.document.getElementById("error")!.textContent!, /conflict changed/);
  const calls = f.calls.length;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(requests.length, 2, "Retry reloads instead of resending a stale version");
  assert.deepEqual(f.calls.slice(calls), ["bootstrap"]);
  assert.equal(section.querySelectorAll("dl").length, 0, "a reload drops the reviewed customer names");

  reviewReply = { ok: true, value: { projectId: "1", lotId: "GP-26Q9", jiraCustomer: "Fictional Customer A", sqlCustomer: "Fictional Customer B", previous: null, version: "b".repeat(64) } };
  resolveReply = { ok: true, value: { resolved: true } };
  section.querySelector<HTMLButtonElement>("#conflict-list button")!.click();
  await f.settled();
  assert.equal(section.querySelectorAll("dt").length, 2);
  section.querySelector<HTMLButtonElement>(".actions button")!.click();
  await f.settled();
  assert.deepEqual(requests.slice(2), [{ issueId: "31" }, { issueId: "31", use: "jira", version: "b".repeat(64) }]);
  assert.equal(section.hidden, true);
  assert.match(f.status.textContent!, /GP-26Q9 now keeps the Jira customer/);
  assert.ok(f.document.activeElement?.id === "save");
});

test("a conflict that disappears before review reloads without offering a choice", async () => {
  const extra: Record<string, unknown> = {
    lotCustomerConflicts: [
      { issueId: "31", issueKey: "DEMO-31", lotId: "GP-26Q9" },
      { issueId: "32", issueKey: "DEMO-32", lotId: "GP-26Q10" },
    ],
  };
  const f = await fixture(true, undefined, {}, undefined, (name) => {
    if (name !== "legacyLotCustomer") return;
    extra.lotCustomerConflicts = (extra.lotCustomerConflicts as unknown[]).slice(1);
    return { ok: true, value: null };
  }, undefined, extra);
  const review = f.document.querySelector<HTMLButtonElement>("#conflict-list button")!;
  review.focus();
  review.click();
  await f.settled();
  assert.equal(f.document.getElementById("customer-conflicts")!.hidden, false);
  assert.equal(f.document.activeElement?.getAttribute("aria-label"), "Review customer for lot GP-26Q10");
  assert.equal(review.isConnected, false);
  (f.document.activeElement as HTMLButtonElement).click();
  await f.settled();
  assert.equal(f.document.getElementById("customer-conflicts")!.hidden, true);
  assert.equal(f.document.querySelectorAll("#conflict-list .actions button").length, 0);
  assert.match(f.status.textContent!, /no longer has a customer conflict/);
  assert.ok(f.document.activeElement?.id === "save");
});

function graphSelfTest(f: Awaited<ReturnType<typeof fixture>>) {
  return async () => {
    f.button.click();
    await f.settled();
    const rows = [...f.document.querySelectorAll("#optional-results > li")];
    return rows.find((row) => /^Teamwork Graph/.test(row.textContent!))!.textContent!;
  };
}
const graphRowReply = (name: string) =>
  name === "selfTest"
    ? {
        ok: true,
        value: {
          ok: true,
          sampleReady: true,
          checks: [{ name: "SQL storage", ok: true, message: "Ready." }],
          reference: passedReference,
          optional: [
            { name: "Teamwork Graph", ok: false, checked: false, message: "Graph access is not checked here." },
            { name: "MCP", ok: false, checked: false, message: "Not checked here." },
          ],
        },
      }
    : undefined;

test("Self-test runs browser Teamwork Graph probe and reports honest empty/error fallback without failing core checks", async () => {
  const f = await fixture(true, undefined, {}, undefined, graphRowReply);
  const run = graphSelfTest(f);
  const edges = (ids: string[]) => ({ data: { jiraWorkItemHierarchy: { edges: ids.map((issueId) => ({ node: { issueId } })), pageInfo: { hasNextPage: false } } } });

  f.graph.reply = async () => edges(["9", "10", "4"]);
  let row = await run();
  assert.match(row, /^Teamwork Graph: ready/);
  assert.match(row, /answered as you with 2 work items linked to DEMO-4/);
  assert.match(row, /Preview/);
  assert.deepEqual({ ...f.graph.calls[0].variables }, { id: "ari:cloud:jira:fictional-cloud:issue/4" });
  assert.match(f.status.textContent!, /Investigation ready/);
  assert.match(f.document.getElementById("optional-results")!.textContent!, /MCP: not checked/);

  f.graph.reply = async () => edges([]);
  row = await run();
  assert.match(row, /^Teamwork Graph: not confirmed/);
  assert.match(row, /no work items linked to DEMO-4.*the reference standard it calibrates in Jira.*empty answer.*not confirmed/);
  assert.match(f.status.textContent!, /Investigation ready/);

  f.graph.reply = async () => ({ errors: [{ message: "Forbidden" }] });
  row = await run();
  assert.match(row, /^Teamwork Graph: needs attention/);
  assert.match(row, /refused the linked-item query.*Preview feature/);
  assert.match(f.status.textContent!, /Investigation ready/);

  f.graph.reply = undefined;
  row = await run();
  assert.match(row, /^Teamwork Graph: needs attention.*unavailable in this fixture/);
  assert.equal(f.results.hidden, false);
  assert.match(f.status.textContent!, /Investigation ready/);

  f.graph.reply = () => new Promise(() => {});
  row = await run();
  assert.match(row, /^Teamwork Graph: needs attention.*did not answer within 10 seconds/);
  assert.ok(f.delays.includes(10_000));
  assert.match(f.status.textContent!, /Investigation ready/);
});

test("a refused Graph hierarchy query keeps the Self-test Graph row ready when linked items answer, without a second hop", async () => {
  const f = await fixture(true, undefined, {}, undefined, graphRowReply);
  const run = graphSelfTest(f);
  const edges = (ids: string[]) => ({ data: { jiraWorkItemHierarchy: { edges: ids.map((issueId) => ({ node: { issueId } })), pageInfo: { hasNextPage: false } } } });
  const refused = { errors: [{ message: "Fictional PARENT schema refusal" }] };

  f.graph.reply = async (_variables, query) => (/kinds: \[PARENT\]/.test(query!) ? refused : edges(["9", "10"]));
  let row = await run();
  assert.match(row, /^Teamwork Graph: ready/);
  assert.match(row, /answered as you with 2 work items linked to DEMO-4.*Graph hierarchy not available/);
  assert.match(f.status.textContent!, /Investigation ready/);
  assert.ok(f.graph.calls.some((call) => /kinds: \[PARENT\]/.test(call.query)));
  assert.deepEqual(
    f.graph.calls.filter((call) => /kinds: \[LINKED/.test(call.query)).map((call) => call.variables!.id),
    ["ari:cloud:jira:fictional-cloud:issue/4"],
  );

  f.graph.calls.length = 0;
  f.graph.reply = async (_variables, query) => (/kinds: \[PARENT\]/.test(query!) ? refused : edges([]));
  row = await run();
  assert.match(row, /^Teamwork Graph: not confirmed/);
  assert.match(row, /no work items linked to DEMO-4.*Graph hierarchy not available/);
});

test("the Teamwork Graph probe waits for a ready sample in Jira records mode", async () => {
  for (const sample of [{ count: 0, ready: false }, { count: 16, ready: false, id: "mass-v3" }]) {
    const notReady = await fixture(true, undefined, {}, sample, graphRowReply);
    notReady.graph.reply = async () => assert.fail("No probe before the sample evidence is ready.");
    assert.match(await graphSelfTest(notReady)(), /^Teamwork Graph: not checked.*not checked here/);
    assert.equal(notReady.graph.calls.length, 0);
  }

  const storage = await fixture(true, undefined, {}, undefined, (name) =>
    name === "bootstrap" ? undefined : graphRowReply(name), undefined, { recordsMode: "forge-storage" });
  storage.graph.reply = async () => assert.fail("App storage creates no Jira links to probe.");
  assert.match(await graphSelfTest(storage)(), /^Teamwork Graph: not checked/);
  assert.equal(storage.graph.calls.length, 0);
});

test("Preview the investigation shows the engine's sample look-back before setup, labelled as fictional and not enforcing release", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  const button = f.document.getElementById("preview-investigation-button") as HTMLButtonElement;
  const report = f.document.getElementById("preview-report") as HTMLDivElement;
  assert.equal(button.textContent!.trim(), "Preview the investigation");
  assert.equal(button.disabled, false, "available before a space is chosen or settings are saved");
  assert.equal((f.document.getElementById("project") as HTMLSelectElement).value, "");
  assert.equal(report.hidden, true);
  button.click();
  await f.settled();
  assert.equal(report.hidden, false);
  assert.deepEqual(f.calls, ["bootstrap", "previewInvestigation"], "one click runs only the read-only preview resolver");
  assert.equal(f.document.getElementById("problem")!.hidden, true);
  const text = report.textContent!.replace(/\s+/g, " ");
  assert.match(text, /71 measurements, 65 in scope, 16 requiring review\./);
  assert.match(text, /Step change policy \(sample default\): 49 still conforms, 8 now fails, 8 indeterminate\./);
  assert.doesNotMatch(text, /Saved policy/);
  assert.equal(
    f.document.getElementById("preview-failure")!.textContent,
    "Failed 18 Nov 2026 · as-found 80 ± 0.1 mg · k = 2",
  );
  assert.match(
    text,
    /Preview only: fictional sample data computed in memory\. It is not held in Jira and does not enforce release\./,
  );
  assert.match(
    text,
    /Next step: run real setup\..*Run guided setup.*saves settings itself.*Check release workflow.*holds the flagged lot and installs the release gate/,
  );
  assert.doesNotMatch(text, /save settings, then choose Run guided setup/);
  assert.equal(
    f.document.getElementById("preview-consequence")!.textContent,
    "16 results need review. Shipped to Fictional Customer B (lot GP-26Q2) and Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 7 results.",
  );
  const rows = [...report.querySelectorAll("#preview-lots tbody tr")].map((row) =>
    [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
  );
  assert.deepEqual(rows, [
    ["GP-26Q1", "Fictional Customer A", "Shipped", "3", "still conforms", "0"],
    ["GP-26Q2", "Fictional Customer B", "Shipped", "9", "now fails", "1"],
    ["GP-26Q3", "Fictional Customer C", "Shipped", "29", "now fails", "8"],
    ["GP-26Q4", "Fictional Customer A", "Unshipped", "24", "now fails", "7"],
  ]);
  assert.match(report.querySelector("#preview-evidence")!.textContent!, /Evidence hash: [a-f0-9]{64}/);
  assert.ok(f.document.activeElement === button);
  assert.match(f.status.textContent!, /Preview ready.*no Jira or SQL writes.*real setup/);
  assert.deepEqual(rail(f).resolvers(), [], "no write resolver ran");
});

test("Preview the investigation remains available when the release workflow preflight refuses setup", async () => {
  const message = 'Workflow "Fictional workflow" is shared with another space. Associate an editable copy with this space.';
  const f = await fixture(true, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name) => {
    if (name === "preflightWorkflow") return { ok: true, value: { compatible: false, message } };
  });
  const r = rail(f);
  r.prepare.click();
  await f.settled();
  assert.equal(r.error(), message);
  assert.deepEqual(r.resolvers(), [], "walkthrough stopped before save, create, install or verify");
  assert.deepEqual(r.states(), [`Stopped: ${message}`, "Not started", "Not started", "Not started"]);
  const button = f.document.getElementById("preview-investigation-button") as HTMLButtonElement;
  assert.equal(button.disabled, false);
  button.click();
  await f.settled();
  const report = f.document.getElementById("preview-report") as HTMLDivElement;
  assert.equal(report.hidden, false);
  assert.equal(f.document.getElementById("problem")!.hidden, true);
  const text = report.textContent!.replace(/\s+/g, " ");
  assert.match(text, /71 measurements, 65 in scope, 16 requiring review\./);
  assert.match(text, /49 still conforms, 8 now fails, 8 indeterminate/);
  assert.match(text, /Fictional Customer B \(lot GP-26Q2\) and Fictional Customer C \(lot GP-26Q3\)/);
  assert.match(text, /does not enforce release/);
  assert.deepEqual(r.resolvers(), [], "preview wrote nothing: no save, create, install or verify resolver ran");
  assert.equal(f.calls.includes("previewInvestigation"), true);
});

test("Preview the investigation stays available when the settings bootstrap fails", async () => {
  const f = await fixture(true, "SQL");
  const button = f.document.getElementById("preview-investigation-button") as HTMLButtonElement;
  assert.equal(button.disabled, false, "the preview does not need loaded settings");
  button.click();
  await f.settled();
  const report = f.document.getElementById("preview-report") as HTMLDivElement;
  assert.equal(report.hidden, false);
  assert.deepEqual(f.calls, ["bootstrap", "previewInvestigation"]);
  assert.match(
    report.textContent!.replace(/\s+/g, " "),
    /71 measurements, 65 in scope, 16 requiring review\./,
  );
  assert.match(f.status.textContent!, /Preview ready/);
  assert.equal(f.document.getElementById("problem")!.hidden, false);
  assert.match(f.document.getElementById("error")!.textContent!, /Lab settings have not loaded/);
  f.flags.loadError = undefined;
  (f.document.getElementById("retry") as HTMLButtonElement).click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "bootstrap").length, 2);
  assert.equal(f.document.getElementById("problem")!.hidden, true);
});

test("Preview the investigation renders resolver text without executing markup", async () => {
  const payload = structuredClone(previewValue);
  payload.unit = "kg";
  const injected = '<img src=x onerror="window.previewInjected=true">';
  payload.report.results[payload.report.results.findIndex((row) => row.lot === "GP-26Q1")] = {
    ...payload.report.results.find((row) => row.lot === "GP-26Q1")!,
    customer: injected,
  };
  payload.report.assumptions = [injected];
  payload.correction.report.customers = [{ customer: injected, lots: ["GP-26Q3"] }];
  payload.correction.report.hash = injected;
  const f = await fixture(true, undefined, {}, { count: 16, ready: true, id: "mass-v3" }, (name) =>
    name === "previewInvestigation" ? { ok: true, value: payload } : undefined,
  );
  (f.document.getElementById("preview-investigation-button") as HTMLButtonElement).click();
  await f.settled();
  const report = f.document.getElementById("preview-report") as HTMLDivElement;
  assert.equal(report.hidden, false);
  assert.equal(report.querySelectorAll("img").length, 0);
  assert.equal((f.dom.window as unknown as { previewInjected?: boolean }).previewInjected, undefined);
  assert.match(f.document.getElementById("preview-failure")!.textContent!, /± 0\.1 kg · k = 2$/);
  assert.match(report.querySelector("#preview-lots tbody")!.textContent!, /<img src=x onerror=/);
  assert.match(report.querySelector("#preview-evidence")!.textContent!, /<img src=x onerror=/);
  (f.document.getElementById("preview-correction-toggle") as HTMLButtonElement).click();
  assert.equal(report.querySelectorAll("img").length, 0);
  assert.equal((f.dom.window as unknown as { previewInjected?: boolean }).previewInjected, undefined);
  assert.match(report.querySelector("#preview-correction-table tbody")!.textContent!, /<img src=x onerror=/);
  assert.match(report.querySelector("#preview-correction-summary")!.textContent!, /<img src=x onerror=/);
});

test("Try the correction toggles between the before view and a side-by-side fictional before and after comparison", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  const previewButton = f.document.getElementById("preview-investigation-button") as HTMLButtonElement;
  const report = f.document.getElementById("preview-report") as HTMLDivElement;
  previewButton.click();
  await f.settled();
  const beforeHtml = report.innerHTML;
  const toggle = () =>
    f.document.getElementById("preview-correction-toggle") as HTMLButtonElement;
  assert.equal(toggle().tagName, "BUTTON");
  assert.equal(toggle().type, "button");
  assert.equal(toggle().textContent, "Try the correction");
  assert.equal(toggle().getAttribute("aria-pressed"), "false");
  assert.equal(toggle().getAttribute("aria-describedby"), "preview-correction-help");
  assert.equal(toggle().disabled, false);
  assert.equal(
    f.document.getElementById("preview-correction-help")!.textContent,
    "Fictional preview: runs the GP-BAL01-03 ↔ GP-BAL01-20 reading exchange on the in-memory sample and shows before and after side by side. It does not hold or release anything in Jira.",
  );
  assert.ok(report.querySelector("#preview-lots"));
  assert.equal(report.querySelector("#preview-correction-table") === null, true);

  toggle().focus();
  toggle().click();
  assert.deepEqual(f.calls, ["bootstrap", "previewInvestigation"], "toggling uses the preview already in memory");
  assert.equal(toggle().getAttribute("aria-pressed"), "true");
  assert.equal(toggle().textContent, "Try the correction");
  assert.ok(f.document.activeElement === toggle(), "focus stays on the toggle");
  assert.equal(report.querySelector("#preview-lots") === null, true);
  assert.equal(report.querySelector("#preview-figures") === null, true);
  assert.equal(report.querySelector("#preview-consequence") === null, true);
  assert.match(
    report.textContent!.replace(/\s+/g, " "),
    /Preview only: fictional sample data computed in memory\. The correction is applied in memory only; nothing is saved, held or released in Jira\./,
  );
  assert.equal(
    report.querySelector("#preview-correction-table caption")!.textContent,
    "Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-20",
  );
  const rows = [...report.querySelectorAll("#preview-correction-table tbody tr")].map((row) =>
    [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
  );
  assert.deepEqual(rows, [
    ["Still conforms", "49", "49"],
    ["Now fails", "8", "8"],
    ["Indeterminate", "8", "8"],
    ["In scope", "65", "65"],
    ["Requiring review", "16", "16"],
    ["Shipped customers needing review (changed)", "Fictional Customer B, Fictional Customer C", "Fictional Customer C"],
    ["GP-26Q1 now fails", "0", "0"],
    ["GP-26Q1 requiring review (shipped)", "0", "0"],
    ["GP-26Q2 now fails (changed)", "1", "0"],
    ["GP-26Q2 requiring review (shipped) (changed)", "1", "0"],
    ["GP-26Q3 now fails", "5", "5"],
    ["GP-26Q3 requiring review (shipped)", "8", "8"],
    ["GP-26Q4 now fails (changed)", "2", "3"],
    ["GP-26Q4 requiring review (unshipped) (changed)", "7", "8"],
    ["Evidence hash (changed)", previewValue.report.hash, previewValue.correction.report.hash],
  ]);
  assert.equal(previewValue.report.hash, "054dcd29d3942b943cd35800f0279d401660c7f912d99b9e31b2516afb0e521f");
  assert.equal(previewValue.correction.report.hash, "5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72");
  assert.deepEqual(
    [...report.querySelectorAll("#preview-correction-table tr.changed th")].map((cell) => cell.textContent),
    [
      "Shipped customers needing review (changed)",
      "GP-26Q2 now fails (changed)",
      "GP-26Q2 requiring review (shipped) (changed)",
      "GP-26Q4 now fails (changed)",
      "GP-26Q4 requiring review (unshipped) (changed)",
      "Evidence hash (changed)",
    ],
  );
  assert.equal(
    report.querySelector("#preview-changes-heading")!.textContent,
    "What changes",
  );
  assert.equal(
    report.querySelector("#preview-correction-summary")!.getAttribute("aria-labelledby"),
    "preview-changes-heading",
  );
  assert.deepEqual(
    [...report.querySelectorAll("#preview-correction-summary li")].map((item) => item.textContent),
    [
      "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review.",
      "Fictional Customer B leaves review. Fictional Customer C stays in review.",
      "GP-26Q2 loses a failure: now fails 1 → 0, requiring review 1 → 0.",
      "GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8.",
    ],
  );
  assert.match(f.status.textContent!, /Correction preview on.*in memory only.*Nothing is held or released in Jira/);
  const evidenceText = report.querySelector("#preview-evidence")!.textContent!;
  assert.match(evidenceText, /Evidence hash before the exchange: 054dcd29/);
  assert.match(
    evidenceText,
    new RegExp(`Evidence hash after the exchange: ${previewValue.correction.report.hash}`),
  );
  assert.doesNotMatch(evidenceText, /Evidence hash: /);

  toggle().click();
  assert.equal(toggle().getAttribute("aria-pressed"), "false");
  assert.equal(toggle().textContent, "Try the correction");
  assert.ok(f.document.activeElement === toggle());
  assert.equal(report.innerHTML, beforeHtml, "the before view is restored exactly");
  assert.deepEqual(f.calls, ["bootstrap", "previewInvestigation"]);
  assert.match(f.status.textContent!, /Correction preview off.*before the exchange/);
  assert.deepEqual(rail(f).resolvers(), []);
});

test("Preview the correction reaches the unchanged-totals insight in one click from first open and leads with What changes", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  const button = f.document.getElementById("preview-correction-button") as HTMLButtonElement;
  const report = f.document.getElementById("preview-report") as HTMLDivElement;
  assert.equal(button.textContent!.trim(), "Preview the correction");
  assert.equal(button.disabled, false, "available before a space is chosen or settings are saved");
  assert.equal(report.hidden, true);
  button.focus();
  button.click();
  await f.settled();
  assert.equal(report.hidden, false);
  assert.deepEqual(f.calls, ["bootstrap", "previewInvestigation"], "one click runs only the read-only preview resolver");
  assert.equal(f.document.getElementById("problem")!.hidden, true);
  assert.ok(f.document.activeElement === button, "focus stays on the preview action");
  assert.match(f.status.textContent!, /Correction preview on.*in memory only.*Nothing is held or released in Jira/);
  assert.deepEqual(
    [...report.children]
      .filter((child) => child.querySelector("summary")?.textContent !== "Choose two readings")
      .map((child) => child.id || child.className),
    [
      "preview-notice",
      "preview-heading",
      "preview-failure",
      "actions preview-actions",
      "preview-correction-help",
      "preview-changes-heading",
      "preview-correction-summary",
      "table-scroll",
      "preview-next-step",
      "preview-evidence",
    ],
    "What changes leads the correction view before the comparison table",
  );
  const heading = report.querySelector("#preview-changes-heading")!;
  const table = report.querySelector("#preview-correction-table")!;
  assert.ok(
    heading.compareDocumentPosition(table) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    "the What changes heading and summary come before the detailed comparison table",
  );
  assert.deepEqual(
    [...report.querySelectorAll("#preview-correction-summary li")].map((item) => item.textContent),
    [
      "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review.",
      "Fictional Customer B leaves review. Fictional Customer C stays in review.",
      "GP-26Q2 loses a failure: now fails 1 → 0, requiring review 1 → 0.",
      "GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8.",
    ],
  );
  const toggle = f.document.getElementById("preview-correction-toggle") as HTMLButtonElement;
  assert.equal(toggle.textContent, "Try the correction");
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  assert.deepEqual(rail(f).resolvers(), [], "the correction preview wrote nothing");
  toggle.click();
  assert.ok(report.querySelector("#preview-figures"));
  assert.equal(
    (f.document.getElementById("preview-correction-toggle") as HTMLButtonElement).textContent,
    "Try the correction",
  );
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  assert.deepEqual(f.calls, ["bootstrap", "previewInvestigation"], "the correction button reuses the loaded preview");
  assert.equal(
    (f.document.getElementById("preview-correction-toggle") as HTMLButtonElement).textContent,
    "Try the correction",
  );
  assert.match(
    f.status.textContent!,
    /Correction preview on.*in memory only.*Nothing is held or released in Jira/,
  );
});

const unchangedExchange: [string, string] = ["GP-BAL01-03", "GP-BAL01-18"];
const changedExchange: [string, string] = ["GP-BAL01-03", "GP-BAL01-17"];
const exchangeReplies = [enginePreview(unchangedExchange), enginePreview(changedExchange)];

function readingChooser(f: Awaited<ReturnType<typeof fixture>>) {
  const report = f.document.getElementById("preview-report")!;
  const summary = [...report.querySelectorAll("details > summary")].find(
    (entry) => entry.textContent?.trim() === "Choose two readings",
  ) as HTMLElement | undefined;
  assert.ok(summary, "the correction offers Choose two readings inside its result");
  const details = summary.closest("details")!;
  details.open = true;
  const [first, second] = details.querySelectorAll("select");
  assert.ok(first && second, "two native selects manage the reading pair");
  const buttons = [...details.querySelectorAll("button")];
  const recalculate = buttons.find((entry) => entry.textContent?.trim() === "Recalculate exchange");
  const canonical = buttons.find((entry) => entry.textContent?.trim() === "Use default example");
  assert.ok(recalculate && canonical, "the exchange can be recalculated or reset to the preset");
  const caption = () => report.querySelector("#preview-correction-table caption")?.textContent ?? "";
  const result = () => report.querySelector("#preview-correction-summary")?.textContent ?? "";
  const choose = (select: HTMLSelectElement, id: string) => {
    select.value = id;
    assert.equal(select.value, id, `${id} is offered for selection`);
    select.dispatchEvent(new f.dom.window.Event("change", { bubbles: true }));
  };
  return { report, summary, first, second, recalculate, canonical, caption, result, choose };
}

for (const [label, exchange, customers] of [
  ["03 ↔ 18 (control)", unchangedExchange, "Fictional Customer B, Fictional Customer C"],
  ["03 ↔ 17", changedExchange, "Fictional Customer C"],
  ["03 ↔ 20 (default example)", previewValue.correction.exchange, "Fictional Customer C"],
] as const) {
  test(`Exchange amendment shortcut ${label} selects readings for live recalculation`, async () => {
    const requests: unknown[] = [];
    const calculated = enginePreview(exchange);
    const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name, payload) => {
      if (name !== "previewInvestigation" || !payload) return;
      requests.push(structuredClone(payload));
      return { ok: true, value: calculated };
    });
    (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
    await f.settled();
    const ui = readingChooser(f);
    assert.match(ui.caption(), new RegExp(previewValue.correction.exchange.join(" ↔ ")));
    if (exchange !== unchangedExchange) ui.choose(ui.first, "GP-BAL01-01");
    const shortcut = [...ui.first.closest("details")!.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === label);
    assert.ok(shortcut, `the chooser offers ${label}`);
    shortcut.click();
    assert.deepEqual([ui.first.value, ui.second.value], exchange);
    assert.equal(ui.caption(), "", "selection leaves the comparison empty");
    assert.equal(ui.result(), "", "selection leaves the consequences empty");
    assert.deepEqual(f.calls, ["bootstrap", "previewInvestigation"]);
    assert.deepEqual(requests, []);
    ui.recalculate.click();
    await waitFor(() => assert.match(ui.caption(), new RegExp(exchange.join(" ↔ "))), {
      container: f.document.body,
    });
    assert.deepEqual(requests, [{ exchange }]);
    const shipped = [...ui.report.querySelectorAll("#preview-correction-table tbody tr")].find(
      (row) => row.querySelector("th")?.textContent?.startsWith("Shipped customers needing review"),
    );
    assert.equal(shipped?.querySelector("td:last-child")?.textContent, customers);
    assert.match(ui.report.querySelector("#preview-evidence")!.textContent!, new RegExp(calculated.correction.report.hash));
    if (exchange === unchangedExchange) {
      assert.deepEqual(
        calculated.correction.report.results.map(({ overall }) => overall),
        calculated.report.results.map(({ overall }) => overall),
      );
    }
    assert.deepEqual(rail(f).resolvers(), []);
  });
}

test("Exchange amendment explains the scope and overlap of the independent census beside the fields", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  const ui = readingChooser(f);
  assert.match(ui.first.closest("details")!.textContent!.replace(/\s+/g, " "),
    /Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list\. The 16 are included in the 52\./);
});

test("Exchange amendment explains who renews the hold after a saved exchange outside the default example", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  const ui = readingChooser(f);
  assert.match(ui.first.closest("details")!.textContent!.replace(/\s+/g, " "),
    /Renewing a hold after any saved exchange other than 03 ↔ 20 needs a second person\./);
});

test("Exchange amendment repeats the preview-only disclosure inside the chooser", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  const ui = readingChooser(f);
  assert.match(ui.report.querySelector("#preview-notice")!.textContent!, /Preview only.*nothing is saved/i);
  assert.match(ui.first.closest("details")!.textContent!, /Preview only, nothing saved/i);
});

test("Feature 1.7 clears an old exchange result and ignores a delayed reply for an earlier pair", async () => {
  const requests: unknown[] = [];
  let deliverEarlier: (reply: unknown) => void = () => assert.fail("earlier exchange was not requested");
  const earlier = new Promise((resolve) => { deliverEarlier = resolve; });
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name, payload) => {
    if (name !== "previewInvestigation" || !payload) return;
    requests.push(structuredClone(payload));
    const exchange = (payload as { exchange: [string, string] }).exchange;
    if (exchange[1] === unchangedExchange[1]) return earlier;
    return { ok: true, value: exchangeReplies[1] };
  });
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  let ui = readingChooser(f);
  assert.match(ui.caption(), /GP-BAL01-03 ↔ GP-BAL01-20/);
  ui.choose(ui.second, unchangedExchange[1]);
  assert.equal(ui.caption(), "", "changing the selection clears the old calculation");
  assert.equal(ui.result(), "", "changing the selection clears the old consequence summary");
  assert.doesNotMatch(ui.report.querySelector("#preview-evidence")!.textContent!, /Evidence hash after the exchange/);
  ui = readingChooser(f);
  ui.recalculate.click();
  await waitFor(() => assert.deepEqual(requests, [{ exchange: unchangedExchange }]), { container: f.document.body });

  ui = readingChooser(f);
  ui.choose(ui.second, changedExchange[1]);
  ui = readingChooser(f);
  ui.recalculate.click();
  await waitFor(() => assert.match(ui.caption(), /GP-BAL01-03 ↔ GP-BAL01-17/), { container: f.document.body });
  assert.match(ui.result(), /Fictional Customer B leaves review/);
  assert.match(ui.result(), /GP-26Q2 loses a failure.*GP-26Q4 gains a failure/);
  deliverEarlier({ ok: true, value: exchangeReplies[0] });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, [{ exchange: unchangedExchange }, { exchange: changedExchange }]);
  assert.match(ui.caption(), /GP-BAL01-03 ↔ GP-BAL01-17/);
  assert.equal(readingChooser(f).second.value, changedExchange[1]);
  assert.match(ui.result(), /Fictional Customer B leaves review/);
  assert.doesNotMatch(ui.report.textContent!, new RegExp(exchangeReplies[0].correction.report.hash));
  assert.deepEqual(rail(f).resolvers(), []);
});

test("Feature 1.8 refuses a different or reversed returned pair and accepts the matching reply", async () => {
  let reply = exchangeReplies[1];
  const requests: unknown[] = [];
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name, payload) => {
    if (name !== "previewInvestigation" || !payload) return;
    requests.push(structuredClone(payload));
    return { ok: true, value: reply };
  });
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  let ui = readingChooser(f);
  ui.choose(ui.second, unchangedExchange[1]);
  for (const badReply of [
    exchangeReplies[1],
    enginePreview([unchangedExchange[1], unchangedExchange[0]]),
  ]) {
    reply = badReply;
    readingChooser(f).recalculate.click();
    await waitFor(() => {
      const alert = ui.report.querySelector("[role=alert]");
      assert.match(alert?.textContent ?? "", /exchange|reading/i, "the failed calculation has visible guidance");
    }, { container: f.document.body });
    ui = readingChooser(f);
    assert.equal(ui.caption(), "", "a mismatched reply cannot produce a comparison");
    assert.equal(ui.result(), "", "a mismatched reply cannot replace the consequences");
    assert.equal(ui.second.value, unchangedExchange[1]);
    assert.doesNotMatch(ui.report.textContent!, new RegExp(badReply.correction.report.hash));
  }
  reply = exchangeReplies[0];
  readingChooser(f).recalculate.click();
  await waitFor(() => assert.match(ui.caption(), /GP-BAL01-03 ↔ GP-BAL01-18/), { container: f.document.body });
  assert.deepEqual(requests, Array.from({ length: 3 }, () => ({ exchange: unchangedExchange })));
  assert.match(ui.result(), /Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate/);
  assert.match(ui.result(), /No customer enters or leaves review\. Fictional Customer B and Fictional Customer C stay in review\./);
  assert.match(ui.report.textContent!, /in memory|in-memory/);
  const shipped = [...ui.report.querySelectorAll("#preview-correction-table tbody tr")].find(
    (entry) => entry.querySelector("th")?.textContent?.startsWith("Shipped customers needing review"),
  );
  assert.match(shipped?.querySelector("th")?.textContent ?? "", /unchanged/);
  assert.deepEqual([...shipped!.querySelectorAll("td")].map((cell) => cell.textContent), [
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer B, Fictional Customer C",
  ]);
});

for (const buttonId of ["preview-investigation-button", "preview-correction-button"]) {
  test(`FP-01 refuses a noncanonical default from ${buttonId}, then retries the canonical exchange`, async () => {
    let reply = exchangeReplies[0];
    const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name) =>
      name === "previewInvestigation" ? { ok: true, value: reply } : undefined,
    );
    const click = async (id: string) => {
      (f.document.getElementById(id) as HTMLButtonElement).click();
      await f.settled();
    };
    const report = f.document.getElementById("preview-report")!;
    const problem = f.document.getElementById("problem")!;
    await click(buttonId);
    assert.equal(report.hidden, true, "an inconsistent default must never render");
    assert.equal(problem.hidden, false);
    assert.match(problem.textContent!, /The preview did not match the default example\. Choose Retry to run it again\./);

    reply = previewValue;
    await click("retry");
    assert.equal(problem.hidden, true);
    await click("preview-correction-button");
    let ui = readingChooser(f);
    assert.match(ui.caption(), /GP-BAL01-03 \u2194 GP-BAL01-20/);

    reply = exchangeReplies[0];
    await click("preview-investigation-button");
    assert.equal(problem.hidden, false, "refresh must also refuse a bad default");
    ui = readingChooser(f);
    ui.canonical.click();
    assert.match(ui.caption(), /GP-BAL01-03 \u2194 GP-BAL01-20/);
    assert.match(ui.result(), /Fictional Customer B leaves review/);
    assert.deepEqual(f.calls, ["bootstrap", ...Array(3).fill("previewInvestigation")]);
  });
}

test("FP-02 refuses the canonical corrected report labelled as 03 and 18 and permits retry", async () => {
  const selected = exchangeReplies[0];
  const staleReplies = [
    { ...previewValue, correction: { ...previewValue.correction, exchange: unchangedExchange } },
    { ...selected, report: { ...selected.report, hash: previewValue.correction.report.hash } },
    {
      ...selected,
      correction: {
        ...selected.correction,
        report: {
          ...selected.correction.report,
          calculationSemanticsVersion: selected.report.calculationSemanticsVersion - 1,
        },
      },
    },
  ];
  let reply = staleReplies[0];
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name, payload) =>
    name === "previewInvestigation" && payload ? { ok: true, value: reply } : undefined,
  );
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  const ui = readingChooser(f);
  ui.choose(ui.second, unchangedExchange[1]);
  const alert = ui.report.querySelector("[role=alert]")!;
  for (const stale of staleReplies) {
    reply = stale;
    ui.recalculate.click();
    await waitFor(() => assert.ok(alert.textContent || ui.caption()), { container: f.document.body });
    assert.match(alert.textContent!, /exchange/i);
    assert.equal(ui.caption(), "");
    assert.equal(ui.result(), "");
    assert.equal(ui.second.value, unchangedExchange[1]);
    assert.doesNotMatch(ui.report.textContent!, new RegExp(stale.correction.report.hash));
  }

  reply = selected;
  ui.recalculate.click();
  await waitFor(() => assert.match(ui.caption(), /GP-BAL01-03 \u2194 GP-BAL01-18/), { container: f.document.body });
  assert.equal(alert.textContent, "");
  assert.match(ui.result(), /Fictional Customer B and Fictional Customer C stay in review/);
});

test("Feature 1.9 keeps the original investigation and restores the canonical correction in one action", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name, payload) =>
    name === "previewInvestigation" && payload ? { ok: true, value: exchangeReplies[0] } : undefined,
  );
  const before = f.document.getElementById("preview-investigation-button") as HTMLButtonElement;
  const correction = f.document.getElementById("preview-correction-button") as HTMLButtonElement;
  before.click();
  await f.settled();
  const report = f.document.getElementById("preview-report")!;
  assert.match(report.querySelector("#preview-figures")!.textContent!, /Step change policy/);
  assert.doesNotMatch(report.textContent!, /Choose two readings/);
  correction.click();
  await f.settled();
  let ui = readingChooser(f);
  ui.choose(ui.second, unchangedExchange[1]);
  readingChooser(f).recalculate.click();
  await waitFor(() => assert.match(ui.caption(), /GP-BAL01-03 ↔ GP-BAL01-18/), { container: f.document.body });
  ui = readingChooser(f);
  ui.canonical.click();
  await waitFor(() => assert.match(ui.caption(), /GP-BAL01-03 ↔ GP-BAL01-20/), { container: f.document.body });
  assert.match(ui.result(), /Fictional Customer B leaves review/);
  assert.equal(readingChooser(f).second.value, previewValue.correction.exchange[1]);
  const toggle = () => f.document.getElementById("preview-correction-toggle") as HTMLButtonElement;
  toggle().click();
  assert.equal(toggle().getAttribute("aria-pressed"), "false");
  assert.match(report.querySelector("#preview-figures")!.textContent!, /16 requiring review/);
  assert.doesNotMatch(report.textContent!, /Choose two readings/);
  toggle().click();
  assert.equal(toggle().getAttribute("aria-pressed"), "true");
  assert.match(readingChooser(f).caption(), /GP-BAL01-03 ↔ GP-BAL01-20/);
  assert.deepEqual(rail(f).resolvers(), []);
});

test("Feature 1.10 Thermal removes the chooser and refuses a late mass exchange result", async () => {
  let deliver: (reply: unknown) => void = () => assert.fail("exchange was not requested");
  const pending = new Promise((resolve) => { deliver = resolve; });
  const f = await fixture(true, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name, payload) =>
    name === "previewInvestigation" && payload ? pending : undefined,
    undefined, { samples: thermalSamples },
  );
  const preview = f.document.getElementById("preview-correction-button") as HTMLButtonElement;
  preview.click();
  await f.settled();
  let ui = readingChooser(f);
  ui.choose(ui.second, unchangedExchange[1]);
  ui = readingChooser(f);
  ui.recalculate.click();
  await waitFor(() => assert.equal(f.calls.filter((name) => name === "previewInvestigation").length, 2), {
    container: f.document.body,
  });
  const thermal = f.document.getElementById("sample-choice") as HTMLSelectElement;
  ui.choose(thermal, "thermal");
  assertThermalConfigure(f);
  deliver({ ok: true, value: exchangeReplies[0] });
  await new Promise<void>((resolve) => setImmediate(resolve));
  ui.recalculate.dispatchEvent(new f.dom.window.Event("click"));
  preview.dispatchEvent(new f.dom.window.Event("click"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(ui.report.childElementCount, 0);
  assert.equal(f.calls.filter((name) => name === "previewInvestigation").length, 2);
  assert.doesNotMatch(f.status.textContent!, /exchange|correction/i);
});

test("Feature 1.11 exposes labelled native controls, recorded readings and readable comparison structure in dark mode", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  f.document.documentElement.dataset.colorMode = "dark";
  (f.document.getElementById("preview-correction-button") as HTMLButtonElement).click();
  await f.settled();
  const ui = readingChooser(f);
  const eligible = previewValue.report.results.filter((row) => row.instrumentId === "BAL-01");
  assert.equal(eligible.length, 23);
  const choices = (select: HTMLSelectElement) => [...select.options].filter((option) => option.value);
  const checkChoices = (select: HTMLSelectElement, expected: typeof eligible) => {
    assert.deepEqual(choices(select).map((option) => option.value).sort(), expected.map((row) => row.measurementId).sort());
    for (const option of choices(select)) {
      const row = expected.find((reading) => reading.measurementId === option.value)!;
      assert.ok(option.textContent?.includes(row.measurementId), option.value);
      assert.ok(option.textContent?.includes(row.lot), option.value);
      assert.ok(option.textContent?.replace(/[ ,]/g, "").includes(`${row.value}${row.unit}`), option.value);
    }
  };
  checkChoices(ui.first, eligible);
  for (const current of eligible) {
    const { first } = readingChooser(f);
    ui.choose(first, current.measurementId);
    checkChoices(readingChooser(f).second, eligible.filter((row) => row.lot !== current.lot));
  }
  const controls = readingChooser(f);
  controls.choose(controls.first, changedExchange[0]);
  controls.choose(readingChooser(f).second, changedExchange[1]);
  const draft = readingChooser(f);
  assert.match(draft.first.labels?.[0]?.textContent ?? "", /\S/);
  assert.match(draft.second.labels?.[0]?.textContent ?? "", /\S/);
  for (const control of [draft.summary, draft.first, draft.second, draft.recalculate, draft.canonical]) {
    control.focus();
    assert.ok(f.document.activeElement === control, `${control.tagName} is keyboard-focusable`);
  }
  draft.canonical.click();
  await waitFor(() => assert.match(ui.caption(), /GP-BAL01-03 ↔ GP-BAL01-20/), { container: f.document.body });
  const restored = readingChooser(f);
  const table = restored.report.querySelector("#preview-correction-table")!;
  assert.ok(table.closest(".table-scroll"), "the comparison has a local overflow wrapper");
  assert.equal(table.querySelectorAll("thead th[scope=col]").length, 3);
  assert.ok(table.querySelector("tbody th[scope=row]"));
  assert.match(restored.report.querySelector("#preview-notice")!.textContent!, /fictional/i);
});

test("Try the correction keeps a customer name containing a comma in one sentence", async () => {
  const payload = structuredClone(previewValue);
  const renamed = "Fictional Customer B, Inc.";
  for (const report of [payload.report, payload.correction.report]) {
    for (const row of report.results)
      if (row.customer === "Fictional Customer B") row.customer = renamed;
    for (const group of report.customers)
      if (group.customer === "Fictional Customer B") group.customer = renamed;
  }
  const f = await fixture(true, undefined, {}, { count: 16, ready: true, id: "mass-v3" }, (name) =>
    name === "previewInvestigation" ? { ok: true, value: payload } : undefined,
  );
  (f.document.getElementById("preview-investigation-button") as HTMLButtonElement).click();
  await f.settled();
  (f.document.getElementById("preview-correction-toggle") as HTMLButtonElement).click();
  const rows = [
    ...f.document.querySelectorAll("#preview-correction-table tbody tr"),
  ].map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
  assert.deepEqual(
    rows.find((cells) => cells[0]?.startsWith("Shipped customers needing review")),
    [
      "Shipped customers needing review (changed)",
      "Fictional Customer B, Inc., Fictional Customer C",
      "Fictional Customer C",
    ],
  );
  const summary = [
    ...f.document.querySelectorAll("#preview-correction-summary li"),
  ].map((item) => item.textContent);
  assert.equal(
    summary.includes(
      "Fictional Customer B, Inc. leaves review. Fictional Customer C stays in review.",
    ),
    true,
  );
});

test("Try the correction works when the release workflow preflight refuses setup", async () => {
  const message = 'Workflow "Fictional workflow" is shared with another space. Associate an editable copy with this space.';
  const f = await fixture(true, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name) => {
    if (name === "preflightWorkflow") return { ok: true, value: { compatible: false, message } };
  });
  const r = rail(f);
  r.prepare.click();
  await f.settled();
  assert.equal(r.error(), message);
  assert.deepEqual(r.states(), [`Stopped: ${message}`, "Not started", "Not started", "Not started"]);
  (f.document.getElementById("preview-investigation-button") as HTMLButtonElement).click();
  await f.settled();
  (f.document.getElementById("preview-correction-toggle") as HTMLButtonElement).click();
  const report = f.document.getElementById("preview-report") as HTMLDivElement;
  assert.equal(report.hidden, false);
  assert.equal(f.document.getElementById("problem")!.hidden, true);
  const text = report.textContent!.replace(/\s+/g, " ");
  assert.match(text, /Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-20/);
  assert.match(text, /49 still conforms, 8 now fails, 8 indeterminate/);
  assert.match(text, /Fictional Customer B leaves review\. Fictional Customer C stays in review\./);
  assert.match(text, /GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8\./);
  assert.ok(text.includes(previewValue.report.hash));
  assert.ok(text.includes(previewValue.correction.report.hash));
  assert.match(text, /does not hold or release anything in Jira/);
  assert.deepEqual(r.resolvers(), [], "the correction preview wrote nothing");
  assert.deepEqual(
    f.calls.filter((name) =>
      !["bootstrap", "projectDetails", "preflightWorkflow", "previewInvestigation"].includes(name),
    ),
    [],
  );
  assert.equal(f.calls.filter((name) => name === "previewInvestigation").length, 1);
});

test("Configure shows the fixed read sentence when its first invoke rejects", async () => {
  const f = await fixture(
    true,
    undefined,
    {},
    { count: 16, ready: true, id: "mass-v2" },
    async (name) => {
      if (name === "bootstrap")
        throw new Error("HOST-ONLY bootstrap function timed out");
      return undefined;
    },
  );
  assert.equal(
    f.document.getElementById("error")!.textContent!,
    "Forge did not return a reply. This can happen on the first open after install or an update.",
  );
  assert.doesNotMatch(f.document.body.textContent!, /HOST-ONLY|timed out/);
});

test("Configure malformed bootstrap replies show the fixed read sentence without decode errors", async () => {
  for (const reply of [
    null,
    {},
    { body: null },
    { body: { ok: "yes" } },
    { body: { ok: false } },
    { ok: true, value: null },
    { body: { ok: true, value: null } },
    { ok: true, value: {} },
    { body: { ok: true, value: {} } },
    { body: { ok: true, value: { projects: [], linkTypes: [], samples: [], sample: {}, settings: null, settingsVersion: null, defaultSample: "mass-v2", failure: null } } },
  ]) {
    const f = await fixture(false, undefined, {}, undefined, (name) =>
      name === "bootstrap" ? reply : undefined,
    );
    assert.equal(
      f.document.getElementById("error")!.textContent!,
      "Forge did not return a reply. This can happen on the first open after install or an update.",
    );
    assert.doesNotMatch(f.document.body.textContent!, /Cannot use|in operator|reading '|TypeError/);
  }
  for (const extra of [
    { projects: [null] },
    { lotCustomerConflicts: [null] },
    { failure: { id: null } },
  ]) {
    const f = await fixture(true, undefined, {}, undefined, undefined, undefined, extra);
    assert.equal(
      f.document.getElementById("error")!.textContent,
      "Forge did not return a reply. This can happen on the first open after install or an update.",
    );
    assert.deepEqual(f.calls, ["bootstrap"]);
  }
});

test("Configure Reload reads setup after an unconfirmed release-gate installation", async () => {
  const f = await fixture();
  f.mutation.run = async () => ({ ok: true, value: {} });
  (f.document.getElementById("install-gate") as HTMLButtonElement).click();
  await f.settled();
  assert.match(f.document.getElementById("error")!.textContent!, /Forge did not confirm/);
  const reload = f.document.getElementById("retry") as HTMLButtonElement;
  assert.equal(reload.textContent, "Reload");
  reload.click();
  await f.settled();
  assert.deepEqual(f.calls.filter((name) => name !== "projectDetails"), [
    "bootstrap", "installReleaseGate", "bootstrap",
  ]);
});

test("Configure malformed Self-test replies show fixed guidance without decode errors", async () => {
  for (const reply of [{ body: { ok: false } }, { body: { ok: true, value: null } }, { ok: true, value: { checks: null } }]) {
    const f = await fixture(
      true,
      undefined,
      {},
      { count: 16, ready: true, id: "mass-v2" },
      (name) => name === "selfTest" ? reply : undefined,
    );
    f.button.click();
    await f.settled();
    assert.equal(
      f.document.getElementById("error")!.textContent!,
      "Forge did not return a reply. This can happen on the first open after install or an update.",
    );
    assert.doesNotMatch(f.document.body.textContent!, /Cannot use|in operator|reading '|TypeError/);
  }
});

test("R2-06 malformed Self-test statuses cannot announce investigation readiness", async () => {
  const failedSql = { name: "SQL storage", ok: false, message: "SQL storage needs attention." };
  const failedReference = { name: "Reference arithmetic", ok: false, message: "Reinstall and retry." };
  for (const id of ["mass-v3", "thermal"] as const) {
    let value: unknown;
    const f = await fixture(true, undefined, {}, { count: 18, ready: true, id }, (name) =>
      name === "selfTest" && value !== undefined ? { ok: true, value } : undefined,
    );
    f.button.click();
    await f.settled();
    assert.match(f.status.textContent!, /Investigation ready/, id);
    for (const malformed of [
      { ok: "false", sampleReady: "false", checks: [failedSql] },
      { ok: true, sampleReady: "false", checks: [] },
      { ok: true, sampleReady: true, checks: [failedSql] },
      { ok: true, sampleReady: true, checks: [], reference: failedReference },
    ]) {
      value = { reference: passedReference, optional: [], ...malformed };
      const before = f.calls.length;
      f.button.click();
      await f.settled();
      assert.doesNotMatch(f.status.textContent!, /Investigation ready|self-test passed/, id);
      assert.equal(f.results.hidden, true, id);
      assert.equal(
        f.document.getElementById("error")!.textContent,
        "Forge did not return a reply. This can happen on the first open after install or an update.",
      );
      assert.deepEqual(f.calls.slice(before), ["selfTest"]);
    }
  }
});

test("R2-09 malformed Configure previews show fixed guidance before rendering", async () => {
  let value: unknown;
  const f = await fixture(true, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name) =>
    name === "previewInvestigation" ? { ok: true, value } : undefined,
  );
  const preview = f.document.getElementById("preview-investigation-button") as HTMLButtonElement;
  const report = f.document.getElementById("preview-report")!;
  for (const malformed of [
    { report: {} },
    { ...previewValue, report: { ...previewValue.report, results: [null] } },
    { ...previewValue, correction: { ...previewValue.correction, report: {} } },
  ]) {
    value = malformed;
    preview.click();
    await f.settled();
    assert.equal(
      f.document.getElementById("error")!.textContent,
      "Forge did not return a reply. This can happen on the first open after install or an update.",
    );
    assert.equal(report.hidden, true);
  }
  value = previewValue;
  preview.click();
  await f.settled();
  assert.equal(report.hidden, false);
  assert.match(f.status.textContent!, /Preview ready/);
  assert.equal(f.calls.filter((name) => name === "previewInvestigation").length, 4);
  assert.deepEqual(rail(f).resolvers(), []);
});

test("Configure renders a sanitized Self-test probe row without the raw marker", async () => {
  const marker = "RAW_PROBE_TYPE_MARKER at probeAgent";
  const row = "The app's read-only run_lookback handler did not answer: Containment stopped on an unexpected reply from Jira or storage (TypeError). Retry; if it repeats, open Configure and run Self-test. Panel and Lab remain available. Rovo chat and MCP Connected apps are tenant-gated and are not checked here.";
  const f = await fixture(
    true,
    undefined,
    {},
    { count: 16, ready: true, id: "mass-v2" },
    (name) =>
      name === "selfTest"
        ? {
            ok: true,
            value: {
              ok: true,
              sampleReady: true,
              checks: [],
              reference: passedReference,
              optional: [{ name: "Rovo/MCP handlers", ok: false, checked: true, message: row }],
            },
          }
        : undefined,
  );
  f.button.click();
  await f.settled();
  const integrations = f.document.getElementById("optional-results")!;
  assert.match(integrations.textContent!, /Rovo\/MCP handlers: needs attention/);
  assert.ok(integrations.textContent!.includes(row));
  assert.doesNotMatch(f.document.body.textContent!, new RegExp(marker));
});

function assertThermalConfigure(f: Awaited<ReturnType<typeof fixture>>) {
  const { document } = f;
  for (const id of [
    "preview-investigation", "preview-investigation-button", "preview-correction-button",
    "prepare-walkthrough", "setup-rail-help", "setup-rail", "start-here-guide",
    "verify-gate", "gate-verification-help",
  ]) {
    assert.ok(document.getElementById(id)?.closest("[hidden]"), id);
  }
  const visible = document.body.cloneNode(true) as HTMLElement;
  for (const hidden of visible.querySelectorAll("[hidden]")) hidden.remove();
  assert.doesNotMatch(visible.textContent!, /mass-v3|GP-26Q4|14 July|one-person sample|numbered path|Verify on held sample lot/i);
  assert.match(visible.textContent!, /Manual workflow setup/);
  assert.match(visible.textContent!, /misspelled name\s+refuses every approval/);
  assert.match(visible.textContent!, /unverified/i);
  for (const id of ["save", "check-workflow", "install-gate", "self-test"]) {
    const button = document.getElementById(id) as HTMLButtonElement;
    assert.ok(!button.closest("[hidden]"), id);
    assert.equal(button.disabled, false, id);
  }
  assert.equal(document.getElementById("check-workflow")!.hasAttribute("aria-describedby"), false);
}

const thermalSamples = (["mass-v3", "mass-v2", "thermal"] as const).map(
  (id) => ({ id, name: SAMPLES[id].name }),
);

test("R2-10 malformed bootstrap operation never auto-creates a sample", async () => {
  for (const id of ["mass-v3", "thermal"] as const) {
    const sample = { count: 0, ready: false, creating: true, id };
    for (const state of [
      { ...sample, operation: {}, generation: SAMPLE_GENERATION },
      { ...sample, operation: "malformed", generation: "malformed" },
      { ...sample, operation: SAMPLE_GENERATION, generation: REPLACEMENT_GENERATION },
      { ...sample, creating: "false", operation: SAMPLE_GENERATION, generation: SAMPLE_GENERATION },
    ]) {
      const f = await fixture(
        true, undefined, {}, sample,
        (name) => name === "createSample" ? { ok: false, error: "Invalid operation." } : undefined,
        undefined, { samples: thermalSamples, sample: state },
      );
      assert.equal(f.calls.includes("createSample"), false, id);
      assert.equal(
        f.document.getElementById("error")!.textContent,
        "Forge did not return a reply. This can happen on the first open after install or an update.",
      );
      (f.document.getElementById("retry") as HTMLButtonElement).click();
      await f.settled();
      assert.deepEqual(f.calls, ["bootstrap", "bootstrap"]);
    }
  }
});

test("Configure follows the empty-site thermal choice and clears the previous mass preview", async () => {
  const payloads: unknown[] = [];
  const f = await fixture(true, undefined, {}, { count: 0, ready: false, id: "mass-v3" }, (name, payload) => {
    if (name === "saveSettings") return { ok: true, value: { message: "Saved." } };
    if (name === "createSample") {
      payloads.push(payload);
      return { ok: true, value: { done: true, message: "Created." } };
    }
  }, undefined, { samples: thermalSamples });
  const button = (id: string) => f.document.getElementById(id) as HTMLButtonElement;
  button("preview-correction-button").click();
  await f.settled();
  assert.match(f.status.textContent!, /Correction preview on/);
  const choice = f.document.getElementById("sample-choice") as HTMLSelectElement;
  choice.value = "thermal";
  choice.dispatchEvent(new f.dom.window.Event("change"));
  assertThermalConfigure(f);
  assert.equal(f.status.textContent, "");
  assert.equal(f.document.getElementById("preview-report")?.childElementCount, 0);
  const calls = f.calls.slice();
  for (const id of ["prepare-walkthrough", "preview-investigation-button", "preview-correction-button", "verify-gate"])
    button(id).dispatchEvent(new f.dom.window.Event("click"));
  assert.deepEqual(f.calls, calls);
  button("check-workflow").click();
  await f.settled();
  assert.equal(f.calls.at(-1), "preflightWorkflow");
  button("save").click();
  await f.settled();
  assert.equal(choice.value, "thermal");
  assertThermalConfigure(f);
  button("create").click();
  await f.settled();
  assert.deepEqual(payloads.map((payload) => ({ ...(payload as object) })), [{ sample: "thermal", projectId: "1" }]);
  choice.value = "mass-v3";
  choice.dispatchEvent(new f.dom.window.Event("change"));
  assert.equal(button("prepare-walkthrough").hidden, false);
  assert.equal(f.document.getElementById("check-workflow")!.getAttribute("aria-describedby"), "setup-rail-help");
  button("preview-correction-button").click();
  await f.settled();
  assert.equal(f.calls.filter((name) => name === "previewInvestigation").length, 2);
});

for (const sample of [
  { count: 0, ready: false, creating: true, id: "thermal", operation: SAMPLE_GENERATION },
  { count: 3, ready: false, id: "thermal" },
  { count: 0, ready: false, resetRequired: true, id: "thermal" },
  { count: 13, ready: true, id: "thermal" },
  { count: 0, ready: false, resetting: true, id: "thermal", resetOperation: RESET_OPERATION },
]) {
  test(`Configure uses the persisted thermal identity with the picker option switched off (${JSON.stringify(sample)})`, async () => {
    const f = await fixture(true, undefined, {}, sample, undefined, undefined, {
      samples: SELECTABLE_SAMPLES.filter((id) => id !== "thermal").map((id) => ({ id, name: SAMPLES[id].name })),
    });
    assertThermalConfigure(f);
    const choice = f.document.getElementById("sample-choice") as HTMLSelectElement;
    assert.equal(choice.value, "");
    assert.equal(choice.disabled, true);
    assert.equal(f.calls.includes("createSample"), false);
  });
}

test("Configure resumes a saved thermal Create without mass-v3 setup", async () => {
  const sample = { count: 0, ready: false, creating: true, id: "thermal", operation: SAMPLE_GENERATION };
  const f = await fixture(true, undefined, {}, sample, (name, payload) => {
    if (name !== "createSample") return;
    assert.deepEqual({ ...(payload as object) }, { operation: SAMPLE_GENERATION });
    Object.assign(sample, { count: 13, ready: true, creating: false, operation: undefined });
    return { ok: true, value: { done: true, message: "Created." } };
  }, undefined, { samples: thermalSamples });
  assert.equal(f.calls.filter((name) => name === "createSample").length, 1);
  assertThermalConfigure(f);
});

test("thermal Self-test separates the build check from sample evidence and keeps coverage and failures", async () => {
  let agree = true;
  const f = await fixture(true, undefined, {}, { count: 13, ready: true, id: "thermal" }, (name) => {
    if (name !== "selfTest") return;
    return {
      ok: true,
      value: {
        ok: agree, sampleReady: true, checks: [],
        reference: {
          name: "Reference arithmetic",
          ok: agree,
          message: agree ? "71 of 71 reference rows match. This build recomputed mass-v3." : "70 of 71 reference rows match. Reinstall and retry.",
        },
        optional: [{
          name: "Workflow protection", ok: false, checked: true,
          message: "Workflow protection is unverified. Run guided setup (install) again to record the release status ids.",
        }],
      },
    };
  });
  f.button.click();
  await f.settled();
  assert.match(f.results.textContent!, /Reference arithmetic: passed/);
  assert.doesNotMatch(f.results.textContent!, /71|mass-v3/);
  for (const id of ["optional-results", "gate-protection"]) {
    const text = f.document.getElementById(id)!.textContent!;
    assert.match(text, /unverified.*Install release gate/);
    assert.doesNotMatch(text, /guided setup/);
  }
  agree = false;
  f.button.click();
  await f.settled();
  assert.match(f.results.textContent!, /needs attention.*70 of 71 reference rows match. Reinstall and retry/);
});

test("resetting a thermal site keeps thermal selected and guided setup hidden", async () => {
  const sample = { count: 13, ready: true, id: "thermal", generation: SAMPLE_GENERATION };
  const f = await fixture(true, undefined, {}, sample, (name, payload) => {
    if (name === "resetSample") {
      assert.deepEqual({ ...(payload as object) }, { confirmation: "RESET", generation: SAMPLE_GENERATION });
      Object.assign(sample, { count: 0, ready: false, generation: undefined });
      return { ok: true, value: { done: true, message: "Reset." } };
    }
    if (name === "createSample") {
      assert.deepEqual({ ...(payload as object) }, { sample: "thermal", projectId: "1" });
      Object.assign(sample, { count: 13, ready: true, generation: REPLACEMENT_GENERATION });
      return { ok: true, value: { done: true, message: "Created." } };
    }
  }, undefined, { samples: thermalSamples });
  assertThermalConfigure(f);
  const confirmation = f.document.getElementById("confirmation") as HTMLInputElement;
  confirmation.value = "RESET";
  confirmation.dispatchEvent(new f.dom.window.Event("input"));
  (f.document.getElementById("reset") as HTMLButtonElement).click();
  await f.settled();
  assertThermalConfigure(f);
  assert.equal((f.document.getElementById("sample-choice") as HTMLSelectElement).value, "thermal");
  assert.equal(f.calls.includes("createSample"), false);
  (f.document.getElementById("create") as HTMLButtonElement).click();
  await f.settled();
  assert.deepEqual(rail(f).resolvers(), ["createSample"]);
});

test("retrying a failed bootstrap keeps mass-v3 sections hidden while saved thermal loads", async () => {
  let bootstrapCalls = 0;
  let finishBootstrap!: () => void;
  const waiting = new Promise<void>((resolve) => { finishBootstrap = resolve; });
  const f = await fixture(true, undefined, {}, { count: 13, ready: true, id: "thermal" }, async (name) => {
    if (name !== "bootstrap") return;
    if (++bootstrapCalls === 1) return { ok: false, error: "Settings unavailable." };
    await waiting;
  });
  const preview = f.document.getElementById("preview-investigation")!;
  const prepare = f.document.getElementById("prepare-walkthrough")!;
  assert.equal(preview.hidden, false, "preview is available after the failed load");
  try {
    (f.document.getElementById("retry") as HTMLButtonElement).click();
    assert.equal(bootstrapCalls, 2);
    assert.equal(preview.hidden, true, "preview must wait for the retried bootstrap");
    assert.equal(prepare.hidden, true, "guided setup must wait for the retried bootstrap");
  } finally {
    finishBootstrap();
    await f.settled();
  }
  assertThermalConfigure(f);
});


test("Configure keeps mass controls hidden after a saved thermal bootstrap and work-item type failure", async () => {
  let holdDetails = false;
  let releaseDetails: (() => void) | undefined;
  const f = await fixture(true, "types", {}, { count: 13, ready: true, id: "thermal" }, async (name) => {
    if (name === "projectDetails" && holdDetails) {
      await new Promise<void>((resolve) => {
        releaseDetails = resolve;
      });
    }
    if (name === "selfTest") return {
      ok: true, value: {
        ok: true, sampleReady: true, checks: [],
        reference: { name: "Reference arithmetic", ok: true, message: "71 of 71 reference rows match. This build recomputed mass-v3." },
        optional: [],
      },
    };
  });
  const button = (id: string) => f.document.getElementById(id) as HTMLButtonElement;
  const assertHidden = () => {
    for (const id of [
      "preview-investigation", "preview-investigation-button", "preview-correction-button",
      "prepare-walkthrough", "setup-rail-help", "setup-rail", "start-here-guide",
      "verify-gate", "gate-verification-help",
    ]) assert.ok(f.document.getElementById(id)?.closest("[hidden]"), id);
    for (const id of ["preview-investigation-button", "preview-correction-button", "prepare-walkthrough", "verify-gate"])
      assert.ok(button(id).matches(":disabled") || button(id).closest("[hidden]"), id);
  };
  assert.equal(f.document.getElementById("error")?.textContent, "types could not be read.");
  assert.equal(f.calls.join(","), "bootstrap,projectDetails");
  assertHidden();
  assert.ok(f.document.querySelector("#settings-fields:disabled"));
  assert.ok(f.document.querySelector("#save:disabled"));
  assert.ok(f.document.querySelector("#check-workflow:disabled"));
  for (const id of ["prepare-walkthrough", "preview-investigation-button", "preview-correction-button", "verify-gate"])
    button(id).dispatchEvent(new f.dom.window.Event("click"));
  f.button.click();
  await f.settled();
  assert.match(f.results.textContent!, /Build reference matched\./);
  assert.doesNotMatch(f.results.textContent!, /mass-v3|71 of 71/);

  const massControls = f.document.querySelectorAll("[data-mass]");
  const records: MutationRecord[] = [];
  const track = new f.dom.window.MutationObserver((mutations) => records.push(...mutations));
  for (const control of massControls)
    track.observe(control, { attributeFilter: ["hidden"], attributeOldValue: true });
  try {
    holdDetails = true;
    button("retry").click();
    await waitFor(() => assert.ok(releaseDetails), { container: f.document.body });
    assertHidden();
  } finally {
    releaseDetails?.();
    await f.settled();
    records.push(...track.takeRecords());
    track.disconnect();
  }
  assertHidden();
  assert.ok(records.every((record) => record.oldValue !== null), "Retry must never reveal a mass control");
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails", "selfTest", "bootstrap", "projectDetails"]);
});

for (const configured of [false, true]) {
  test(`Configure retains the base hint text nodes for ${configured ? "mass-v3" : "a fresh site"}`, async () => {
    const f = await fixture(configured, undefined, {}, configured
      ? { count: 18, ready: true, id: "mass-v3" }
      : { count: 0, ready: false });
    // Exact text nodes from 5d0fa68, including the rail help appended by admin.ts.
    const hints = [
    ["#approver-group-help", [`
              The Jira group name, not its ID. Case and surrounding spaces are
              ignored. When set, only members of
              this group can approve releases and onsets, and a misspelled name
              refuses every approval. Leave blank for the one-person sample
              walkthrough. Membership is not re-checked after approval.
              A saved onset whose approval group differs from the current setting
              stops narrowing the suspect window. Lots are assessed against the
              unnarrowed suspect window. Clearing the QA group also makes an
              onset approved under a group stop narrowing the suspect window.
              Narrowing resumes only after the onset is proposed again and a
              different person approves it (a member of the current QA group
              when one is set).
            `]],
    ["#setup-rail-help", [`
            Runs these steps in order with the fictional mass-v3 sample and
            stops at the first one that needs attention.
          `, ` You can check the workflow before saving. Running guided setup checks it before making changes.
            If setup stalls, use a fresh space.
          `]],
    ["#gate-title + p", [`
          Install the second-person check on every transition to the saved
          release statuses in this space's selected workflow. Existing workflow
          rules are preserved. Finish optional sample setup before using
          Verify on held sample lot to record Jira refusal and unchanged
          status. Workflow protection remains unverified until that check passes.
        `]],
    ] as const;
    for (const [selector, expected] of hints) {
      const hint = f.document.querySelector<HTMLElement>(selector)!;
      assert.equal(hint.hidden, false, selector);
      assert.deepEqual([...hint.childNodes].map((node) => node.nodeValue), [...expected], selector);
    }
  });
}


const freshSpace = { id: "9", key: "FRESH", name: "Fictional fresh space" };

test("fresh space creation stays opt-in, disables double clicks and continues through all four guided steps", async () => {
  const saved: Record<string, string> = {};
  const sample = { count: 0, ready: false, id: "mass-v3", generation: "" };
  let finishCreate!: () => void;
  const waiting = new Promise<void>((resolve) => { finishCreate = resolve; });
  const f = await fixture(false, undefined, saved, sample, async (name, payload) => {
    if (name === "createProject") {
      assert.equal(payload, undefined);
      await waiting;
      return { ok: true, value: { project: freshSpace } };
    }
    if (name === "projectDetails")
      assert.equal((payload as { projectId: string }).projectId, freshSpace.id);
    if (name === "saveSettings") {
      assert.equal((payload as { projectId: string }).projectId, freshSpace.id);
      saved.projectId = freshSpace.id;
      return { ok: true, value: { message: "Settings saved." } };
    }
    if (name === "resetSample") {
      assert.deepEqual(structuredClone(payload), { confirmation: "RESET", generation: SAMPLE_GENERATION });
      Object.assign(sample, { count: 0, ready: false, generation: "" });
      return { ok: true, value: { done: true, message: "Sample reset." } };
    }
    if (name === "createSample") {
      assert.equal((payload as { projectId: string }).projectId, freshSpace.id);
      Object.assign(sample, { count: 18, ready: true, generation: SAMPLE_GENERATION });
      return { ok: true, value: { done: true, message: "Sample ready." } };
    }
    if (name === "installReleaseGate")
      return { ok: true, value: { installed: true, transitionCount: 1, message: "Gate installed." } };
    if (name === "verifyReleaseGate") {
      assert.equal((payload as { projectId: string }).projectId, freshSpace.id);
      return verifiedReply;
    }
  }, undefined, { projects: [] });
  const button = f.document.querySelector<HTMLButtonElement>("#create-space");
  assert.ok(button, "fresh-space creation is offered as an explicit button");
  const project = f.document.querySelector<HTMLSelectElement>("#project")!;
  const status = f.document.querySelector("#create-space-status")!;
  assert.equal(button.textContent!.trim(), "Create Jira space");
  assert.equal(button.disabled, false);
  assert.equal(button.hidden, false);
  assert.equal(button.classList.contains("primary"), false);
  assert.equal(project.value, "");
  rail(f).prepare.click();
  assert.deepEqual(f.calls, ["bootstrap"]);
  try {
    button.click();
    assert.equal(button.disabled, true);
    assert.match(status.textContent!, /Creating the Jira software space/);
    const announcement = f.document.querySelector("#create-space-announcement");
    assert.ok(announcement, "creation has a persistent live region");
    assert.equal(announcement.getAttribute("role"), "status");
    assert.equal(announcement.closest('[aria-busy="true"]') === null, true);
    assert.equal(announcement.textContent, status.textContent);
    button.click();
    assert.deepEqual(f.calls, ["bootstrap", "createProject"]);
  } finally {
    finishCreate();
    await f.settled();
  }
  assert.equal(project.value, freshSpace.id);
  assert.equal(project.options[0].text, "Choose a software space");
  assert.equal(project.selectedOptions[0].text, "Fictional fresh space (FRESH)");
  assert.equal(f.document.querySelector<HTMLSelectElement>("#issue-type")!.value, "2");
  assert.ok(f.document.activeElement === project);
  assert.match(status.textContent!, /Fictional fresh space \(FRESH\) selected/);
  assert.deepEqual(f.calls, ["bootstrap", "createProject", "projectDetails"]);
  assert.deepEqual(rail(f).states(), ["Not started", "Not started", "Not started", "Not started"]);

  rail(f).prepare.click();
  await f.settled();
  assert.deepEqual(rail(f).states(), ["Done", "Done", "Done", "Done"]);
  assert.equal(button.hidden, true, "saved settings end project creation");
  assert.equal(project.value, freshSpace.id);
  const confirmation = f.document.querySelector<HTMLInputElement>("#confirmation")!;
  confirmation.value = "RESET";
  confirmation.dispatchEvent(new f.dom.window.Event("input"));
  f.document.querySelector<HTMLButtonElement>("#reset")!.click();
  await f.settled();
  assert.equal(project.value, freshSpace.id, "Reset retains the Jira space");
  assert.equal(button.hidden, true);
  rail(f).prepare.click();
  await f.settled();
  assert.deepEqual(rail(f).states(), ["Done", "Done", "Done", "Done"]);
  assert.deepEqual(f.calls.filter((name) => name === "createProject"), ["createProject"]);
});

test("fresh space creation permission denial keeps the manual picker available and focuses the explanation", async () => {
  const message = "Jira did not allow project creation. Ask a Jira administrator to create the space or choose an existing one.";
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name) =>
    name === "createProject" ? { ok: false, error: message } : undefined);
  const button = f.document.querySelector<HTMLButtonElement>("#create-space");
  assert.ok(button);
  button.click();
  await f.settled();
  const error = f.document.querySelector("#error");
  assert.equal(error?.textContent, message);
  assert.ok(f.document.activeElement === error);
  const project = f.document.querySelector<HTMLSelectElement>("#project")!;
  assert.equal(project.value, "");
  assert.equal(project.disabled, false);
  await chooseSpace(f, "5");
  assert.equal(project.value, "5");
  assert.equal(f.document.querySelector<HTMLSelectElement>("#issue-type")!.value, "2");
  assert.deepEqual(f.calls, ["bootstrap", "createProject", "projectDetails"]);
});

test("fresh space creation keeps its confirmed project when loading work-item types needs Retry", async () => {
  let loadTypes = false;
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name) => {
    if (name === "createProject") return { ok: true, value: { project: freshSpace } };
    if (name === "projectDetails" && !loadTypes)
      return { ok: false, error: "Jira work-item types could not be read." };
  });
  const button = f.document.querySelector<HTMLButtonElement>("#create-space");
  assert.ok(button);
  button.click();
  await f.settled();
  assert.match(f.document.querySelector("#error")!.textContent!, /Jira work-item types could not be read/);
  assert.equal(f.document.querySelector<HTMLSelectElement>("#project")!.value, freshSpace.id);
  assert.equal(f.document.querySelector<HTMLSelectElement>("#issue-type")!.value, "");
  loadTypes = true;
  f.document.querySelector<HTMLButtonElement>("#retry")!.click();
  await f.settled();
  assert.deepEqual(f.calls, ["bootstrap", "createProject", "projectDetails", "projectDetails"]);
  const project = f.document.querySelector<HTMLSelectElement>("#project")!;
  assert.ok(f.document.activeElement === project);
  assert.equal(project.value, freshSpace.id);
  assert.equal(f.document.querySelector<HTMLSelectElement>("#issue-type")!.value, "2");
});

for (const firstTypes of [
  { ok: true, value: { issueTypes: [] } },
  { ok: false, error: "Jira work-item types could not be read." },
]) {
  const scenario = firstTypes.ok ? "empty types" : "a transient type read error";
  test(`SC-07: Configure preserves type Retry after ${scenario}`, async () => {
    let reads = 0;
    const preflightTypes: string[] = [];
    const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name, payload) => {
      if (name === "createProject") return { ok: true, value: { project: freshSpace } };
      if (name === "projectDetails" && ++reads === 1) return firstTypes;
      if (name === "preflightWorkflow") {
        const draft = payload as Record<string, unknown>;
        try {
          preflightTypes.push(parseSettings({ ...draft, recordsMode: "jira" }).issueTypeId);
        } catch (error) {
          return { ok: false, error: (error as Error).message };
        }
      }
    }, undefined, { projects: [] });
    const check = f.document.querySelector<HTMLButtonElement>("#check-workflow")!;
    const problem = f.document.querySelector<HTMLElement>("#problem")!;
    const retry = f.document.querySelector<HTMLButtonElement>("#retry")!;
    const type = f.document.querySelector<HTMLSelectElement>("#issue-type")!;

    f.document.querySelector<HTMLButtonElement>("#create-space")!.click();
    await f.settled();
    const recovery = rail(f).error();
    assert.match(recovery, firstTypes.ok ? /No work-item types are available yet/ : /could not be read/);
    assert.equal(type.value, "");
    rail(f).prepare.click();
    await f.settled();
    assert.equal(rail(f).error(), recovery);
    check.click();
    await f.settled();
    assert.equal(rail(f).error(), recovery);
    f.document.querySelector<HTMLFormElement>("#settings-form")!
      .dispatchEvent(new f.dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await f.settled();
    assert.deepEqual(f.calls, ["bootstrap", "createProject", "projectDetails"]);
    assert.equal(problem.hidden, false);

    retry.click();
    await f.settled();
    assert.deepEqual(f.calls, ["bootstrap", "createProject", "projectDetails", "projectDetails"]);
    assert.equal(type.value, "2");
    assert.equal(problem.hidden, true);
    check.click();
    await f.settled();
    assert.deepEqual(preflightTypes, ["2"]);
  });
}

test("SC-07: choosing an existing space with empty types offers Retry", async () => {
  let reads = 0;
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name) => {
    if (name === "projectDetails" && ++reads === 1)
      return { ok: true, value: { issueTypes: [] } };
  });
  const problem = f.document.querySelector<HTMLElement>("#problem")!;
  const type = f.document.querySelector<HTMLSelectElement>("#issue-type")!;

  await chooseSpace(f, "5");
  assert.equal(type.value, "");
  assert.equal(problem.hidden, false);
  assert.match(rail(f).error(), /No work-item types are available yet/);
  f.document.querySelector<HTMLButtonElement>("#retry")!.click();
  await f.settled();
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails", "projectDetails"]);
  assert.equal(type.value, "2");
  assert.equal(problem.hidden, true);
});

test("SC-07: Retry cannot preflight a type cleared after a workflow failure", async () => {
  const submitted: unknown[] = [];
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name, payload) => {
    if (name === "preflightWorkflow") {
      submitted.push((payload as Record<string, unknown>).issueTypeId);
      return { ok: true, value: { compatible: false, message: "Workflow needs attention." } };
    }
  });
  const type = f.document.querySelector<HTMLSelectElement>("#issue-type")!;
  const retry = f.document.querySelector<HTMLButtonElement>("#retry")!;

  await chooseSpace(f, "5");
  rail(f).prepare.click();
  await f.settled();
  assert.equal(rail(f).error(), "Workflow needs attention.");
  type.value = "";
  type.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  retry.click();
  await f.settled();
  assert.deepEqual(submitted, ["2"]);
  assert.equal(rail(f).error(), "Choose a work-item type before continuing.");
});

test("SC-07: a saved space with empty types keeps settings usable and loads another space", async () => {
  let reads = 0;
  const f = await fixture(true, undefined, {}, { count: 0, ready: false }, (name) => {
    if (name === "projectDetails" && ++reads === 1)
      return { ok: true, value: { issueTypes: [] } };
  });
  const type = f.document.querySelector<HTMLSelectElement>("#issue-type")!;
  assert.equal(f.document.querySelector<HTMLElement>("#problem")!.hidden, false);
  assert.equal(f.document.querySelector<HTMLButtonElement>("#retry")!.textContent, "Retry");
  assert.equal(f.document.querySelector<HTMLButtonElement>("#retry")!.disabled, false);
  assert.equal(
    f.document.getElementById("error")!.textContent,
    "No work-item types are available to you in the saved space. Retry or choose another space.",
  );
  assert.equal(f.status.textContent, "");
  assert.equal(type.value, "");
  assert.equal(type.options[0].text, "No available work-item types");
  assert.equal(f.document.querySelector<HTMLButtonElement>("#save")!.disabled, true);
  assert.equal(f.document.querySelector<HTMLButtonElement>("#check-workflow")!.disabled, true);
  assert.equal(rail(f).prepare.disabled, true);
  await chooseSpace(f, "5");
  assert.equal(type.value, "2");
  assert.equal(f.document.querySelector<HTMLElement>("#problem")!.hidden, true);
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails", "projectDetails"]);
});

test("SC-08: a saved space with no available types keeps Create sample lab, Reset and Open actions available", async () => {
  const details: string[] = [];
  const f = await fixture(true, undefined, {}, undefined, (name, payload) => {
    if (name === "projectDetails") {
      const { projectId } = payload as { projectId: string };
      details.push(projectId);
      if (projectId === "1") return { ok: true, value: { issueTypes: [] } };
    }
  });
  const doc = f.document;
  const fields = doc.querySelector<HTMLFieldSetElement>("#settings-fields")!;
  const type = doc.querySelector<HTMLSelectElement>("#issue-type")!;
  const save = doc.querySelector<HTMLButtonElement>("#save")!;
  const check = doc.querySelector<HTMLButtonElement>("#check-workflow")!;
  const create = doc.querySelector<HTMLButtonElement>("#create")!;
  const openInvestigation = doc.querySelector<HTMLButtonElement>("#open-investigation")!;
  const openFailure = doc.querySelector<HTMLButtonElement>("#open-failure")!;
  const confirmation = doc.querySelector<HTMLInputElement>("#confirmation")!;
  const reset = doc.querySelector<HTMLButtonElement>("#reset")!;

  assert.equal(fields.disabled, false);
  assert.equal(doc.querySelector<HTMLElement>("#problem")!.hidden, false);
  assert.equal(doc.querySelector<HTMLButtonElement>("#retry")!.textContent, "Retry");
  assert.equal(doc.querySelector<HTMLButtonElement>("#retry")!.disabled, false);
  assert.equal(
    doc.getElementById("error")!.textContent,
    "No work-item types are available to you in the saved space. Retry or choose another space.",
  );
  assert.equal(f.status.textContent, "");
  assert.equal(type.value, "");
  assert.equal(type.options[0].text, "No available work-item types");
  assert.equal(save.disabled, true);
  assert.equal(check.disabled, true);
  assert.equal(rail(f).prepare.disabled, true);
  assert.equal(create.hidden, false);
  assert.equal(create.disabled, false);
  assert.equal(openInvestigation.hidden, false);
  assert.equal(openInvestigation.disabled, false);
  assert.equal(openFailure.hidden, false);
  assert.equal(openFailure.disabled, false);
  confirmation.value = "RESET";
  confirmation.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal(reset.disabled, false);

  save.click();
  check.click();
  rail(f).prepare.click();
  doc.querySelector<HTMLFormElement>("#settings-form")!.dispatchEvent(
    new f.dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await f.settled();
  assert.equal(
    f.calls.filter((name) => name === "preflightWorkflow" || name === "saveSettings").length,
    0,
  );

  await chooseSpace(f, "5");
  assert.deepEqual(details, ["1", "5"]);
  assert.equal(type.value, "2");
  assert.equal(save.disabled, false);
  assert.equal(check.disabled, false);
  assert.equal(rail(f).prepare.disabled, false);
  assert.deepEqual(f.calls, ["bootstrap", "projectDetails", "projectDetails"]);
});

test("SC-10: the empty-types message shows once, not in both the alert and the status", async () => {
  const f = await fixture(true, undefined, {}, { count: 0, ready: false }, (name) =>
    name === "projectDetails" ? { ok: true, value: { issueTypes: [] } } : undefined);
  const message = "No work-item types are available to you in the saved space. Retry or choose another space.";
  assert.equal(f.document.getElementById("problem")!.hidden, false);
  assert.equal(f.status.textContent, "");
  assert.equal(f.document.getElementById("error")!.textContent, message);
});

test("SC-10: the empty-types sentence stays in the panel after typing, a link-type change and a successful look-back", async () => {
  const message = "No work-item types are available to you in the saved space. Retry or choose another space.";
  const cases: [string, (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>, string][] = [
    ["typing in Release status", async (f) => {
      const releaseStatus = f.document.querySelector<HTMLInputElement>("#release-status")!;
      releaseStatus.value = "Shipped";
      releaseStatus.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
    }, ""],
    ["choosing a link type", async (f) => {
      const linkType = f.document.querySelector<HTMLSelectElement>("#link-type")!;
      linkType.value = "7";
      linkType.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
      linkType.dispatchEvent(new f.dom.window.Event("change", { bubbles: true }));
    }, ""],
    ["a successful sample look-back", async (f) => {
      f.document.querySelector<HTMLButtonElement>("#run")!.click();
      await f.settled();
    }, "Sample look-back saved."],
  ];
  for (const [label, act, expectedStatus] of cases) {
    const f = await fixture(true, undefined, {}, { count: 18, ready: true, id: "mass-v3", generation: SAMPLE_GENERATION }, (name) => {
      if (name === "projectDetails") return { ok: true, value: { issueTypes: [] } };
      if (name === "runLookBack") return LOOK_BACK_REPLY;
    });
    const problem = f.document.querySelector<HTMLElement>("#problem")!;
    assert.equal(problem.hidden, false, label);
    await act(f);
    assert.equal(problem.hidden, false, label);
    assert.equal(f.document.querySelector("#error")!.textContent, message, label);
    assert.equal(f.status.textContent, expectedStatus, label);
  }
});

test("fresh space creation remains unavailable when setup already exists or admin bootstrap is denied", async () => {
  for (const [configured, sample, error] of [
    [true, { count: 0, ready: false }, undefined],
    [false, { count: 1, ready: false }, undefined],
    [false, { count: 0, ready: false }, "Jira administrator permission is required."],
  ] as const) {
    const f = await fixture(configured, undefined, {}, sample, (name) =>
      name === "bootstrap" && error ? { ok: false, error } : undefined);
    const button = f.document.querySelector<HTMLButtonElement>("#create-space");
    assert.ok(button);
    assert.equal(button.hidden, true);
    assert.equal(button.disabled, true);
    button.dispatchEvent(new f.dom.window.Event("click"));
    assert.equal(f.calls.includes("createProject"), false);
  }
});


test("Reload after a lost fresh-space bridge reply refreshes options and selects the verified receipt", async () => {
  const inventory: Record<string, unknown> = { projects: [] };
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name, payload) => {
    if (name === "createProject") {
      inventory.projects = [freshSpace];
      throw new Error("Bridge reply lost after Jira creation");
    }
    if (name === "bootstrap" && payload !== undefined) {
      assert.deepEqual(structuredClone(payload), { recoverFreshSpace: true });
      inventory.recoveredProject = freshSpace;
    }
    if (name === "projectDetails")
      assert.deepEqual(structuredClone(payload), { projectId: freshSpace.id });
  }, undefined, inventory);
  const project = f.document.querySelector<HTMLSelectElement>("#project")!;
  assert.equal(project.options[0].text, "No software spaces available");
  f.document.querySelector<HTMLButtonElement>("#create-space")!.click();
  await f.settled();
  const retry = f.document.querySelector<HTMLButtonElement>("#retry")!;
  assert.equal(retry.textContent, "Reload");
  retry.click();
  await f.settled();
  assert.equal(project.value, freshSpace.id);
  assert.equal(project.options.length, 2);
  assert.equal(f.document.querySelector<HTMLSelectElement>("#issue-type")!.value, "2");
  assert.deepEqual(f.calls, ["bootstrap", "createProject", "bootstrap", "projectDetails"]);
});

test("Reload refreshes the project list without selecting an unverified space or overwriting manual choices", async () => {
  for (const manual of [false, true]) {
    const existing = { id: "5", key: "OPS", name: "Operations" };
    const inventory: Record<string, unknown> = { projects: manual ? [existing] : [] };
    const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name) => {
      if (name === "createProject") {
        inventory.projects = manual ? [existing, freshSpace] : [freshSpace];
        if (manual) inventory.recoveredProject = freshSpace;
        throw new Error("Bridge reply lost");
      }
    }, undefined, inventory);
    const project = f.document.querySelector<HTMLSelectElement>("#project")!;
    const workType = f.document.querySelector<HTMLSelectElement>("#issue-type")!;
    if (manual) {
      await chooseSpace(f, "5");
      workType.value = "6";
    }
    f.document.querySelector<HTMLButtonElement>("#create-space")!.click();
    await f.settled();
    f.document.querySelector<HTMLButtonElement>("#retry")!.click();
    await f.settled();
    assert.equal([...project.options].some(({ value }) => value === freshSpace.id), true);
    assert.equal(project.value, manual ? "5" : "");
    assert.equal(workType.value, manual ? "6" : "");
    assert.equal(f.calls.filter((name) => name === "projectDetails").length, manual ? 1 : 0);
    assert.equal(f.calls.filter((name) => name === "createProject").length, 1);
  }
});


test("Reload reconciles a lost bridge reply even when Create first needed an ordinary Retry", async () => {
  const inventory: Record<string, unknown> = { projects: [] };
  let creates = 0;
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name, payload) => {
    if (name === "createProject") {
      if (++creates === 1) return { ok: false, error: "Jira reached its rate limit. Retry later." };
      throw new Error("Second create acknowledgement lost");
    }
    if (name === "bootstrap" && payload !== undefined)
      inventory.recoveredProject = freshSpace;
  }, undefined, inventory);
  f.document.querySelector<HTMLButtonElement>("#create-space")!.click();
  await f.settled();
  const retry = f.document.querySelector<HTMLButtonElement>("#retry")!;
  assert.equal(retry.textContent, "Retry");
  retry.click();
  await f.settled();
  assert.equal(retry.textContent, "Reload");
  retry.click();
  await f.settled();
  assert.equal(f.document.querySelector<HTMLSelectElement>("#project")!.value, freshSpace.id);
  assert.deepEqual(f.calls, ["bootstrap", "createProject", "createProject", "bootstrap", "projectDetails"]);
});


test("Retry drops a stale recovered option when Jira proof disappears before types load", async () => {
  const inventory: Record<string, unknown> = { projects: [] };
  let recoveryReads = 0;
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name, payload) => {
    if (name === "createProject") throw new Error("Bridge reply lost");
    if (name === "bootstrap" && payload !== undefined) {
      if (++recoveryReads === 1) inventory.recoveredProject = freshSpace;
      else delete inventory.recoveredProject;
    }
    if (name === "projectDetails") return { ok: false, error: "Types could not be read." };
  }, undefined, inventory);
  f.document.querySelector<HTMLButtonElement>("#create-space")!.click();
  await f.settled();
  const retry = f.document.querySelector<HTMLButtonElement>("#retry")!;
  retry.click();
  await f.settled();
  assert.equal(retry.textContent, "Retry");
  retry.click();
  await f.settled();
  const project = f.document.querySelector<HTMLSelectElement>("#project")!;
  assert.equal(project.value, "");
  assert.equal(project.selectedOptions[0].text, "No software spaces available");
  const types = f.document.querySelector<HTMLSelectElement>("#issue-type")!;
  assert.equal(types.options[0].text, "Choose a space first");
  assert.deepEqual(f.calls, ["bootstrap", "createProject", "bootstrap", "projectDetails", "bootstrap"]);
});


test("SC-10: a saved space with empty types shows a Retry that reloads its saved type", async () => {
  const details: { projectId: string }[] = [];
  let reads = 0;
  const f = await fixture(true, undefined, { issueTypeId: "6" }, { count: 0, ready: false }, (name, payload) => {
    if (name === "projectDetails") {
      details.push(structuredClone(payload) as { projectId: string });
      if (++reads === 1) return { ok: true, value: { issueTypes: [] } };
    }
  });
  const doc = f.document;
  const problem = doc.querySelector<HTMLElement>("#problem")!;
  const retry = doc.querySelector<HTMLButtonElement>("#retry")!;
  const type = doc.querySelector<HTMLSelectElement>("#issue-type")!;
  const save = doc.querySelector<HTMLButtonElement>("#save")!;
  const check = doc.querySelector<HTMLButtonElement>("#check-workflow")!;
  assert.equal(problem.hidden, false);
  assert.equal(retry.disabled, false);
  assert.equal(retry.textContent, "Retry");
  assert.match(doc.getElementById("error")!.textContent!, /saved space/);
  assert.match(doc.getElementById("error")!.textContent!, /Retry or choose another space\.$/);
  assert.equal(f.status.textContent, "");
  assert.equal(type.value, "");
  assert.equal(type.options.length, 1);
  const before = f.calls.length;
  save.click();
  check.click();
  rail(f).prepare.click();
  doc.querySelector<HTMLFormElement>("#settings-form")!.dispatchEvent(
    new f.dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await f.settled();
  assert.equal(f.calls.length, before, "no blank type is sent while the list is empty");

  retry.click();
  await f.settled();
  assert.deepEqual(details, [{ projectId: "1" }, { projectId: "1" }]);
  assert.equal(reads, 2);
  assert.equal(type.value, "6", "the saved work-item type is selected again");
  assert.equal(problem.hidden, true);
  assert.equal(f.status.textContent, "");
});

test("SC-10: Reload recovery with empty types shows Retry and does not call it a saved space", async () => {
  const inventory: Record<string, unknown> = { projects: [] };
  const details: { projectId: string }[] = [];
  let reads = 0;
  const f = await fixture(false, undefined, {}, { count: 0, ready: false }, (name, payload) => {
    if (name === "createProject") {
      inventory.projects = [freshSpace];
      throw new Error("Bridge reply lost after Jira creation");
    }
    if (name === "bootstrap" && payload !== undefined)
      inventory.recoveredProject = freshSpace;
    if (name === "projectDetails") {
      details.push(structuredClone(payload) as { projectId: string });
      if (++reads === 1) return { ok: true, value: { issueTypes: [] } };
    }
  }, undefined, inventory);
  const doc = f.document;
  const project = doc.querySelector<HTMLSelectElement>("#project")!;
  const problem = doc.querySelector<HTMLElement>("#problem")!;
  const retry = doc.querySelector<HTMLButtonElement>("#retry")!;
  const type = doc.querySelector<HTMLSelectElement>("#issue-type")!;
  const createStatus = doc.querySelector("#create-space-status")!;
  doc.querySelector<HTMLButtonElement>("#create-space")!.click();
  await f.settled();
  assert.equal(retry.textContent, "Reload");
  retry.click();
  await f.settled();
  assert.equal(project.value, freshSpace.id);
  assert.equal(problem.hidden, false);
  assert.equal(retry.textContent, "Retry");
  assert.equal(retry.disabled, false);
  assert.equal(f.status.textContent, "");
  assert.doesNotMatch(doc.getElementById("error")!.textContent!, /saved space/);
  assert.match(doc.getElementById("error")!.textContent!, /Retry or choose another space\.$/);
  assert.equal(type.value, "");
  assert.match(createStatus.textContent!, /Work-item types unavailable/);

  retry.click();
  await f.settled();
  assert.deepEqual(details, [{ projectId: freshSpace.id }, { projectId: freshSpace.id }]);
  assert.equal(reads, 2);
  assert.equal(type.value, "2");
  assert.equal(problem.hidden, true);
  assert.equal(f.status.textContent, "");
  assert.equal(createStatus.textContent, "Fictional fresh space (FRESH) selected.");
  assert.deepEqual(f.calls, ["bootstrap", "createProject", "bootstrap", "projectDetails", "projectDetails"]);
});

test("SC-10: a saved type missing from a non-empty list does not claim that no types are available", async () => {
  const f = await fixture(true, undefined, { issueTypeId: "99" }, { count: 0, ready: false }, (name) => {
    if (name === "projectDetails")
      return { ok: true, value: { issueTypes: [{ id: "6", name: "Bug" }, { id: "2", name: "Task" }] } };
  });
  const doc = f.document;
  const problem = doc.querySelector<HTMLElement>("#problem")!;
  const retry = doc.querySelector<HTMLButtonElement>("#retry")!;
  const type = doc.querySelector<HTMLSelectElement>("#issue-type")!;
  const save = doc.querySelector<HTMLButtonElement>("#save")!;
  const check = doc.querySelector<HTMLButtonElement>("#check-workflow")!;
  assert.equal(f.status.textContent, "");
  assert.equal(problem.hidden, true);
  assert.equal(retry.closest("[hidden]")?.id, "problem");
  assert.equal(type.value, "");
  assert.equal(type.options.length, 3);
  assert.equal(save.disabled, true);
  assert.equal(check.disabled, true);
  assert.equal(rail(f).prepare.disabled, true);
  save.click();
  check.click();
  rail(f).prepare.click();
  doc.querySelector<HTMLFormElement>("#settings-form")!.dispatchEvent(
    new f.dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await f.settled();
  assert.equal(
    f.calls.filter((name) => name === "preflightWorkflow" || name === "saveSettings").length,
    0,
  );
  type.value = "2";
  type.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal(save.disabled, false);
  assert.equal(check.disabled, false);
});

test("Configure preview states keep one h1 and ordered heading levels", async () => {
  const f = await fixture(false, undefined, {}, { count: 0, ready: false, id: "mass-v3" });
  const doc = f.document;
  const check = (stage: string) => {
    const outline = [...doc.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")].map(
      (heading) => Number(heading.tagName[1]),
    );
    assert.equal(outline.filter((level) => level === 1).length, 1, stage);
    assert.equal(outline[0], 1, stage);
    for (let index = 1; index < outline.length; index += 1)
      assert.ok(outline[index] <= outline[index - 1] + 1, stage);
  };
  check("initial");
  (doc.getElementById("preview-investigation-button") as HTMLButtonElement).click();
  await f.settled();
  check("preview");
  (doc.getElementById("preview-correction-toggle") as HTMLButtonElement).click();
  check("correction preview");
});
