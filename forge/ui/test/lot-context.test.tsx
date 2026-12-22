import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import { sampleRecords } from "../../src/service.ts";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import type { ImpactRecordData } from "../src/impact-record.ts";
import { uncertaintyNotes } from "../src/CaseImport.tsx";
import { Panel, type PanelData } from "../src/Panel.tsx";
import { ReleaseBlockers } from "../src/ReleaseBlockers.tsx";
import { labReplies } from "../src/lab-replies.ts";
import { decodeReply, PLATFORM_READ_ERROR, PLATFORM_WRITE_ERROR, PlatformReplyError } from "../src/platform-reply.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
class TestResizeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback(
      [{ contentRect: { width: 600 } } as ResizeObserverEntry],
      this,
    );
  }
  unobserve() {}
  disconnect() {}
}
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { act, cleanup, render, fireEvent, waitFor, within } = await import("@testing-library/react");
afterEach(cleanup);

function data(sampleId: "mass-v3" | "thermal" = "mass-v3", lotId = "GP-26Q4"): PanelData {
  const sample = SAMPLES[sampleId];
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    issueId: String(index + 10000),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const lab = sample.lab();
  lab.calibrations = records.flatMap(({ record }) =>
    record.kind === "calibration" ? [record.data] : [],
  );
  const failure = records.find(
    ({ record }) => record.data.id === sample.failureId,
  )!;
  const report = reportForCalibration(
    lab,
    lab.calibrations.find(({ id }) => id === sample.failureId)!,
    "step",
  );
  return {
    lab,
    records,
    revision: "a".repeat(64),
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      recordsMode: "jira",
      writeBack: "system",
    },
    failures: [
      {
        id: sample.failureId,
        issueId: failure.issueId,
        issueKey: failure.issueKey,
      },
    ],
    lots: [],
    report: null,
    reports: null,
    evidence: [],
    lotContext: {
      lotId,
      held: true,
      approval: "stale",
      holdRenewalAvailable: true,
      fictionalHolder: false,
      status: "Held",
      changes: [
        "The saved-policy look-back changed.",
        "The notebook records or settings changed.",
      ],
      sources: [
        {
          issueId: failure.issueId,
          issueKey: failure.issueKey,
          calibrationId: sample.failureId,
          heldSource: true,
          approvedSource: false,
          readings: report.results.filter(
            (row) =>
              row.lot === lotId &&
              (row.overall === "now fails" || row.overall === "indeterminate"),
          ),
        },
      ],
    },
  };
}

test("lot panel leads with its hold, explains changed evidence and opens the source", () => {
  const opened: string[] = [];
  const snapshot = data();
  const result = render(
    <Panel data={snapshot} openIssue={(key) => opened.push(key)} />,
  );
  assert.ok(result.getByRole("heading", { name: "Lot GP-26Q4", level: 1 }));
  assert.ok(result.queryByText("No failed calibration on this item") === null);
  assert.match(result.container.textContent!, /evidence changed since/);
  assert.match(
    result.container.textContent!,
    /Workflow protection is unverified/,
  );
  fireEvent.click(
    result.getByRole("button", { name: /Open source calibration/ }),
  );
  assert.deepEqual(opened, [snapshot.lotContext!.sources[0].issueKey]);
  assert.equal(result.getAllByRole("row").length, 8);
  assert.ok(result.queryByText("GP-BAL01-03") === null);
});

test("the lot banner states what the panel computed, and one approved source never speaks for a blocked lot", () => {
  const banner = (change: (snapshot: PanelData) => void) => {
    const snapshot = data();
    change(snapshot);
    const view = render(<Panel data={snapshot} openIssue={() => {}} />);
    const found = [...view.container.querySelectorAll<HTMLElement>(".banner")].map(
      (node) => [node.dataset.tone, node.querySelector(".plate strong")!.textContent, node.querySelector("svg")!.getAttribute("aria-hidden")],
    );
    view.unmount();
    return found;
  };
  const set = (approval: NonNullable<PanelData["lotContext"]>["approval"], releaseBlocked: boolean, status = "Held") =>
    ({ lotContext, settings }: PanelData) => {
      Object.assign(lotContext!, { approval, releaseBlocked, status, revision: "a".repeat(64) });
      Object.assign(lotContext!.sources[0], { approval, priorApproval: approval === "stale" || approval === "current" ? true : undefined });
      Object.assign(settings, { releaseStatus: "Done" });
    };
  assert.deepEqual(banner(set("awaiting", true)), [["warning", "Waiting for approval", "true"]]);
  assert.deepEqual(banner(set("stale", true)), [["danger", "Approval out of date", "true"]]);
  assert.deepEqual(banner(set("current", false)), [["success", "Approved", "true"]]);
  assert.deepEqual(banner(set("current", false, "Done")), [["success", "Approved and released", "true"]]);
  assert.deepEqual(banner(set("awaiting", true, "Done")), [["danger", "No valid approval", "true"]]);
  assert.deepEqual(
    banner((snapshot) => {
      set("current", true)(snapshot);
      const lot = snapshot.lotContext!;
      lot.sources.push({ ...lot.sources[0], issueId: "19999", calibrationId: "SECOND-FAILURE", approval: "awaiting" });
    }),
    [
      ["warning", "Not ready for release", "true"],
      ["success", "Approval current", "true"],
      ["warning", "Waiting for approval", "true"],
    ],
  );
  assert.deepEqual(
    banner(({ lotContext }) => Object.assign(lotContext!, { held: false, approval: "none", releaseBlocked: false, revision: "a".repeat(64), sources: [], changes: [] })),
    [["neutral", "No hold needed", "true"]],
  );
});

function bannerStates(change: (lot: NonNullable<PanelData["lotContext"]>) => void) {
  const snapshot = data();
  Object.assign(snapshot.lotContext!, { revision: "a".repeat(64), releaseBlocked: true, changes: [] });
  change(snapshot.lotContext!);
  const view = render(<Panel data={snapshot} openIssue={() => {}} />);
  const states = [...view.container.querySelectorAll<HTMLElement>(".banner")].map(
    (node) => [node.dataset.tone, node.querySelector(".plate strong")!.textContent],
  );
  view.unmount();
  return states;
}

test("a current hold on a lot its source does not flag asks for clearing and is never called out of date", () => {
  for (const approval of ["awaiting", "current"] as const) {
    const states = bannerStates((lot) => {
      Object.assign(lot, { approval, releaseBlocked: approval !== "current" });
      Object.assign(lot.sources[0], {
        approval, readings: [], clearable: true, priorApproval: approval === "current" ? true : undefined,
      });
    });
    assert.deepEqual(states.at(-1), ["warning", "Hold to clear"]);
    assert.ok(states.every(([, label]) => !/out of date/.test(label!)), JSON.stringify(states));
  }
  const outdated = bannerStates((lot) =>
    Object.assign(lot.sources[0], { approval: "stale", readings: [], clearable: true, priorApproval: true }));
  assert.deepEqual(outdated, [["danger", "Approval out of date"]]);
});

test("the lot banner calls an approval out of date only when the outdated hold was approved", () => {
  const states = (signed: boolean) => bannerStates((lot) => {
    lot.approval = "current";
    Object.assign(lot.sources[0], { approval: "current", priorApproval: true });
    lot.sources.push({
      ...lot.sources[0], issueId: "19999", calibrationId: "SECOND-FAILURE", approval: "stale",
      priorApproval: signed ? true : undefined,
    });
  });
  assert.deepEqual(states(false)[0], ["danger", "Hold out of date"]);
  assert.deepEqual(states(true)[0], ["danger", "Approval out of date"]);
});

test("What to do next never puts the approved tick beside a lot another calibration may still block", () => {
  for (const released of [false, true]) {
    const snapshot = calibrationData();
    snapshot.containment = {
      holds: [{ lotId: "GP-26Q4", held: true, approved: true, gate: "approved", released, generation: "g1" }],
    } as unknown as PanelData["containment"];
    const view = render(<Panel data={snapshot} openIssue={() => {}} />);
    const chip = [...view.container.querySelectorAll<HTMLElement>(".next-action .chip")].find(
      (node) => node.textContent === (released ? "In a release status" : "On hold"),
    )!;
    assert.equal(chip.dataset.tone, "info");
    view.unmount();
  }
});

test("lot panel explains which source needs onset re-approval", () => {
  const snapshot = data();
  const source = snapshot.lotContext!.sources[0];
  source.onsetNeedsReapproval = true;
  const result = render(<Panel data={snapshot} openIssue={() => {}} />);
  const region = result.getByRole("region", { name: `Source calibration ${source.calibrationId}` });
  assert.equal(within(region).getByRole("status").textContent, "Onset needs re-approval under the current approval rules.");
});

test("lot panel keeps a historical source discoverable with no affected readings", () => {
  const snapshot = data();
  snapshot.lotContext!.holdRenewalAvailable = false;
  snapshot.lotContext!.sources[0].readings = [];
  const result = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.ok(result.getByRole("button", { name: /Open source calibration/ }));
  assert.match(result.container.textContent!, /No readings require review/);
  assert.match(result.container.textContent!, /Renewal is unavailable from the historical source/);
  assert.match(result.container.textContent!, /Ask a qualified person to review the recorded hold/);
  assert.doesNotMatch(result.container.textContent!, /repair the hold/i);
});

test("the lot shows a current approval beside an outstanding independent source", () => {
  const snapshot = data();
  const lot = snapshot.lotContext!;
  lot.approval = "current";
  lot.releaseBlocked = true;
  lot.sources[0].approval = "current";
  lot.sources.push({
    ...lot.sources[0],
    issueId: "19999",
    issueKey: "LAB-NEW",
    calibrationId: "SECOND-FAILURE",
    approvedSource: false,
    approval: "awaiting",
  });
  const view = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert(view.getByText("Release requirements are outstanding."));
  assert(within(view.getByRole("region", { name: `Source calibration ${lot.sources[0].calibrationId}` }))
    .getByText("Current approval covers this source."));
  assert(within(view.getByRole("region", { name: "Source calibration SECOND-FAILURE" }))
    .getByText("A different person needs to approve this source."));
  assert.match(view.container.textContent!, /refuses release pending manual review/);
});

test("the lot describes only visible evidence for an empty projection, regardless of workflow status", () => {
  for (const status of ["Held", "To Do"]) {
    const snapshot = data();
    Object.assign(snapshot.lotContext!, {
      status, held: false, approval: "none", holdRenewalAvailable: false,
      sources: [], changes: [], releaseBlocked: false,
    });
    const view = render(<Panel data={snapshot} openIssue={() => {}} />);
    const content = view.container.textContent!;
    assert.match(content, /The current evidence satisfies the release requirements/);
    assert.doesNotMatch(content, /No hold recorded|No hold or second-person approval is recorded|No readings require review/);
    assert.doesNotMatch(content, /hidden|restricted/i);
    view.unmount();
  }
});

test("a lot with a historical hold directs the viewer to its current review source", () => {
  const snapshot = data();
  const lot = snapshot.lotContext!;
  lot.holdRenewalAvailable = false;
  lot.sources.push({
    ...lot.sources[0],
    issueId: "19999",
    issueKey: "LAB-NEW",
    calibrationId: "CURRENT-FAILURE",
    heldSource: false,
  });
  lot.sources[0].readings = [];
  const view = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.equal(view.getAllByRole("button", { name: /Open source calibration/ }).length, 2);
  assert.match(view.container.textContent!, /Review the current sources below/);
  assert.doesNotMatch(view.container.textContent!, /repair the hold/i);
});

test("lot approval recovery tells the reviewer how to resume and other viewers who must finish", () => {
  const snapshot = data();
  snapshot.lotContext!.approval = "resume-approval";
  const view = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.match(view.container.textContent!, /Your approval was interrupted.*use Approve release/);
  assert.doesNotMatch(view.container.textContent!, /Repair hold/i);

  snapshot.lotContext!.approval = "approval-interrupted";
  view.rerender(<Panel data={snapshot} openIssue={() => {}} />);
  assert.match(view.container.textContent!, /The reviewer who started it must finish/);
  assert.doesNotMatch(view.container.textContent!, /Repair hold|Your approval was interrupted/i);
});

test("App invalidates approved lot evidence during a denied realtime refresh and recovers with a fresh read", async () => {
  const approved = data();
  const oldLot = approved.lotContext!;
  oldLot.approval = "current";
  oldLot.changes = [];
  oldLot.sources[0].approvedSource = true;
  const oldReading = oldLot.sources[0].readings[0].measurementId;
  const oldKey = oldLot.sources[0].issueKey;
  const recovered = data();
  recovered.lotContext!.approval = "awaiting";
  recovered.lotContext!.sources[0].issueKey = "LAB-RENAMED";
  recovered.lotContext!.sources[0].readings = [];
  let read = Promise.resolve(approved);
  let open = async () => { throw new Error(`Could not open ${oldKey}.`); };
  let invalidate!: () => void;
  const client: Client = {
    async request<T>(name: string) {
      assert.equal(name, "panelSnapshot");
      return (await read) as T;
    },
    async watch(onChange) {
      invalidate = onChange;
      return async () => {};
    },
    async notify() {},
    async openIssue() { await open(); },
    async openLab() {},
  };
  const view = render(<App mode="panel" client={client} />);
  await view.findByText(/Second-person approval is current/);
  assert.ok(view.getByRole("rowheader", { name: oldReading }));
  const sourceButton = view.getByRole("button", { name: `Open source calibration ${oldKey}` });
  fireEvent.click(sourceButton);
  await view.findByText(`Could not open ${oldKey}.`);
  let denyNavigation!: (error: Error) => void;
  open = () => new Promise((_resolve, reject) => { denyNavigation = reject; });
  fireEvent.click(view.getByRole("button", { name: "Retry opening work item" }));
  assert.ok(view.getByText(`Opening ${oldKey}…`));

  let deny!: (error: Error) => void;
  read = new Promise((_resolve, reject) => { deny = reject; });
  function assertOldEvidenceHidden() {
    assert.ok(!view.queryByText(/Second-person approval is current/), "Old approval remained visible");
    assert.ok(!view.queryByRole("rowheader", { name: oldReading }), "Old reading remained visible");
    assert.ok(!view.queryByRole("button", { name: `Open source calibration ${oldKey}` }), "Old source remained visible");
    assert.ok(!view.queryByRole("button", { name: "Retry opening work item" }), "Old source navigation could still be retried");
    assert.ok(!view.container.textContent!.includes(oldKey), "Old source key remained visible in navigation feedback");
  }
  await act(async () => invalidate());
  assertOldEvidenceHidden();
  await act(async () => denyNavigation(new Error(`Still could not open ${oldKey}.`)));
  await act(async () => deny(new Error("The requested evidence is unavailable.")));
  assert.match(view.getByRole("alert").textContent!, /requested evidence is unavailable/);
  assertOldEvidenceHidden();

  read = Promise.resolve(recovered);
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText("The hold needs approval from a different person.");
  assert.ok(view.getByRole("button", { name: "Open source calibration LAB-RENAMED" }));
  assert.ok(!view.queryByRole("alert"));
  assertOldEvidenceHidden();
});

test("an unverified calibration panel describes release requirements without promising refusal", () => {
  const snapshot = calibrationData();
  const view = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.match(view.container.textContent!, /Workflow protection is unverified/);
  assert.doesNotMatch(view.container.textContent!, /is refused at release|Jira (?:blocks|refuses) release/i);
  assert.match(view.container.textContent!, /a hold and a different person's approval/);
});

test("the calibration panel explains where each approval is recorded and what renewal replaces", () => {
  const view = render(<Panel data={calibrationData()} openIssue={() => {}} />);
  assert.match(view.container.textContent!, /primary hold's approval in Jira/);
  assert.match(view.container.textContent!, /keeps only the current approval for each additional hold in private app storage/);
  assert.match(view.container.textContent!, /Renewing an additional hold clears its previous approval/);
});

function calibrationData(): PanelData {
  const snapshot = data();
  const calibration = snapshot.lab.calibrations.find(({ id }) => id === snapshot.failures[0].id)!;
  delete snapshot.lotContext;
  snapshot.report = reportForCalibration(snapshot.lab, calibration, "step");
  snapshot.containment = { holds: [] };
  return snapshot;
}

test("calibration and Impact render the dated refusal and the downloaded record hashes that receipt", async (t) => {
  const snapshot = calibrationData();
  const receipt = {
    coverageId: "a".repeat(64),
    releaseStatus: "done",
    transitionId: "51",
    transition: "Release lot",
    status: "Held",
    checkedAt: "2026-12-14T10:30:00.000Z",
  };
  const downloads: Blob[] = [];
  t.mock.method(URL, "createObjectURL", (blob: Blob) => {
    downloads.push(blob);
    return "blob:fictional";
  });
  t.mock.method(dom.window.HTMLAnchorElement.prototype, "click", () => {});
  const view = render(<Panel data={{ ...snapshot, protection: receipt }} openIssue={() => {}} />);
  assert.ok(view.getByText(/verified in a sample check on 2026-12-14.*Release lot.*Held/));
  const impact = within(view.getByRole("region", { name: "Impact assessment record" }));

  async function download(expected: typeof receipt, count: number) {
    fireEvent.click(impact.getByRole("button", { name: "Download" }));
    await waitFor(() => assert.equal(downloads.length, count));
    const date = expected.checkedAt.slice(0, 10);
    assert.match(impact.getByText(/Workflow protection was verified/).textContent!, new RegExp(date));
    const { window } = new JSDOM(await downloads[count - 1].text());
    try {
      const document = window.document;
      const json = document.querySelector("pre.canonical")!.textContent!;
      const { protection, ...evidence } = JSON.parse(json) as ImpactRecordData;
      assert.deepEqual(protection, expected);
      assert.match(document.querySelector(".impact-document")!.textContent!, new RegExp(date));
      const hash = Array.from(document.querySelectorAll("dt"))
        .find((term) => term.textContent === "Record evidence hash (SHA-256)")
        ?.nextElementSibling?.textContent;
      assert.equal(hash, createHash("sha256").update(json, "utf8").digest("hex"));
      return { hash, evidence };
    } finally {
      window.close();
    }
  }

  const first = await download(receipt, 1);
  const next = { ...receipt, checkedAt: "2026-12-15T10:30:00.000Z" };
  view.rerender(<Panel data={{ ...snapshot, protection: next }} openIssue={() => {}} />);
  const second = await download(next, 2);
  assert.deepEqual(second.evidence, first.evidence);
  assert.notEqual(second.hash, first.hash);
});

function actionable(): PanelData {
  const snapshot = data();
  const lot = snapshot.lotContext!;
  Object.assign(lot, { approval: "awaiting", changes: [], releaseBlocked: true, revision: "b".repeat(64) });
  Object.assign(lot.sources[0], { approval: "awaiting", hash: "c".repeat(64), maySign: true });
  lot.sources.push({
    ...lot.sources[0],
    issueId: "19999",
    issueKey: "LAB-NEW",
    calibrationId: "SECOND-FAILURE",
    heldSource: false,
    approval: "none",
    hash: "d".repeat(64),
    maySign: undefined,
  });
  return snapshot;
}

test("the lot panel opens in plain English and acts on each cause with that cause's own source", () => {
  const snapshot = actionable();
  const calls: [string, string][] = [];
  const view = render(
    <Panel data={snapshot} openIssue={() => {}} onLotAction={(action, id) => calls.push([action, id])} />,
  );
  const opener = view.container.querySelector(".opener")!;
  assert.match(opener.textContent!, /^A lot should be held when an instrument used to measure it later fails calibration/);
  assert.match(opener.textContent!, /A person places each hold/);
  assert.equal(opener.textContent!.split(". ").length, 2, "the opener is two sentences");
  const held = within(view.getByRole("region", { name: `Source calibration ${snapshot.lotContext!.sources[0].calibrationId}` }));
  const unheld = within(view.getByRole("region", { name: "Source calibration SECOND-FAILURE" }));
  assert.ok(held.queryByRole("button", { name: /Hold for|Repair hold for/ }) === null, "an awaiting hold needs no repair");
  fireEvent.click(held.getByRole("button", { name: /^Approve release for / }));
  fireEvent.click(unheld.getByRole("button", { name: /^Hold for SECOND-FAILURE/ }));
  assert.ok(unheld.queryByRole("button", { name: /Approve release/ }) === null, "an unheld cause has nothing to approve");
  assert.deepEqual(calls, [
    ["signRelease", snapshot.lotContext!.sources[0].issueId],
    ["holdLot", "19999"],
  ]);
});

test("a held lot opens on its state with the action beside it, then readiness and readings, and hides no safety line", () => {
  const snapshot = actionable();
  const lot = snapshot.lotContext!;
  lot.sources.pop();
  lot.changes = ["The saved-policy look-back changed."];
  const view = render(
    <Panel data={snapshot} openIssue={() => {}} onLotAction={() => {}} readiness={<h2>Readiness</h2>} />,
  );
  const now = view.container.querySelector<HTMLElement>(".source-now")!;
  assert.equal(now.querySelector(".source-state")!.textContent, "A different person needs to approve this source.");
  assert.match(now.textContent!, /Next: check the readings below, then choose Approve release\. You can approve this hold\./);
  const approve = within(now).getByRole("button", { name: /^Approve release for / });
  const order = [
    view.getByRole("heading", { level: 1 }),
    view.container.querySelector(".consequence")!,
    now,
    view.getByRole("heading", { name: "Readiness" }),
    view.getByRole("heading", { name: "Readings that need review" }),
    view.getByRole("table"),
  ];
  for (let index = 1; index < order.length; index++)
    assert.ok(order[index - 1].compareDocumentPosition(order[index]) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  const closed = [...view.container.querySelectorAll("details")];
  assert.equal(closed.length, 1);
  assert.equal(closed[0].open, false);
  for (const line of [approve, ...view.container.querySelectorAll(".consequence, .gate, .gate-reason, .lot-changes, table")])
    assert.ok(!closed.some((entry) => entry.contains(line)));
});

test("an approved lot names the release status in use, and the sample guide never comes before release readiness", () => {
  const snapshot = actionable();
  const lot = snapshot.lotContext!;
  lot.sources.pop();
  Object.assign(lot, { approval: "current", releaseBlocked: false });
  Object.assign(lot.sources[0], { approval: "current", approvedSource: true, maySign: undefined });
  const show = (releaseStatus?: string) => {
    const view = render(
      <Panel
        data={{ ...snapshot, settings: { ...snapshot.settings, releaseStatus } }}
        openIssue={() => {}}
        onLotAction={() => {}}
        guide={<p>Sample guide</p>}
        readiness={<h2>Readiness</h2>}
      />,
    );
    const text = view.container.querySelector(".source-now")!.textContent!;
    assert.ok(
      view.getByRole("heading", { name: "Readiness" }).compareDocumentPosition(view.getByText("Sample guide")) &
        dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    );
    view.unmount();
    return text;
  };
  assert.match(show("Done"), /Next: move the lot to Done in Jira/);
  assert.match(show(undefined), /Next: move the lot to Released in Jira/);
});

test("the lot panel explains a refused approval, offers repair for older evidence and clears only a stale hold", () => {
  const snapshot = actionable();
  const lot = snapshot.lotContext!;
  Object.assign(lot.sources[0], { maySign: false, signReason: "You placed this hold, so a different person must approve it." });
  Object.assign(lot.sources[1], { heldSource: true, approval: "stale", hash: undefined, clearable: true, readings: [] });
  const calls: string[] = [];
  const view = render(<Panel data={snapshot} openIssue={() => {}} onLotAction={(action) => calls.push(action)} />);
  const approve = view.getByRole("button", { name: /^Approve release for / }) as HTMLButtonElement;
  assert.equal(approve.disabled, true);
  assert.equal(
    document.getElementById(approve.getAttribute("aria-describedby")!)!.textContent,
    "You placed this hold, so a different person must approve it.",
  );
  const stale = within(view.getByRole("region", { name: "Source calibration SECOND-FAILURE" }));
  assert.equal(
    stale.getByText(/no longer flags the lot/).textContent,
    "This source no longer flags the lot. Clear its stale hold once every other cause that still flags the lot has current approval.",
  );
  assert.doesNotMatch(view.container.textContent!, /every other cause has current approval/);
  assert.ok(stale.queryByRole("button", { name: /Repair hold|Approve release/ }) === null);
  fireEvent.click(stale.getByRole("button", { name: "Clear stale hold from SECOND-FAILURE on lot GP-26Q4" }));
  lot.sources[0].approval = "stale";
  view.rerender(<Panel data={snapshot} openIssue={() => {}} onLotAction={(action) => calls.push(action)} />);
  fireEvent.click(view.getByRole("button", { name: /^Repair hold for / }));
  assert.deepEqual(calls, ["clearStaleHold", "holdLot"]);
});

test("lot headers point only at actions the lot panel shows", () => {
  const snapshot = actionable();
  const lot = snapshot.lotContext!;
  lot.approval = "approval-interrupted";
  const view = render(<Panel data={snapshot} openIssue={() => {}} onLotAction={() => {}} />);
  assert.match(view.container.textContent!, /Approval was interrupted\. The reviewer who started it must finish it\./);
  assert.doesNotMatch(view.container.textContent!, /from the source calibration/);
  Object.assign(lot, { approval: "stale", holdRenewalAvailable: true });
  Object.assign(lot.sources[0], { approval: "stale", hash: undefined, clearable: true, maySign: undefined, readings: [] });
  view.rerender(<Panel data={snapshot} openIssue={() => {}} onLotAction={() => {}} />);
  assert.match(
    view.container.textContent!,
    /The held source no longer flags this lot\. Use Clear stale hold below once every other cause that still flags the lot has current approval\./,
  );
  assert.doesNotMatch(view.container.textContent!, /every other cause has current approval/);
  assert.doesNotMatch(view.container.textContent!, /use Repair hold/);
  lot.sources[0].clearable = undefined;
  lot.sources[0].hash = "c".repeat(64);
  view.rerender(<Panel data={snapshot} openIssue={() => {}} onLotAction={() => {}} />);
  assert.match(view.container.textContent!, /use Repair hold before renewed approval/);
});

test("the lot panel shows the resolution note for the instruments behind each cause's readings", () => {
  const snapshot = data();
  const source = snapshot.lotContext!.sources[0];
  const none = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.ok(none.queryByRole("note", { name: "Resolution note" }) === null);
  none.unmount();
  source.instruments = snapshot.lab.instruments.filter(({ id }) => source.readings.some((row) => row.instrumentId === id));
  const expected = uncertaintyNotes({ results: source.readings, policy: "step" }, source.instruments).recorded;
  assert.equal(expected, true, "the sample instruments record a resolution");
  const view = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.ok(view.getByRole("note", { name: "Resolution note" }));
});

test("a lot viewer without the evidence binding sees no lot actions", () => {
  const snapshot = actionable();
  delete snapshot.lotContext!.revision;
  snapshot.lotContext!.approval = "resume-approval";
  const view = render(<Panel data={snapshot} openIssue={() => {}} onLotAction={() => assert.fail("no action")} />);
  assert.ok(view.queryByRole("button", { name: /Hold for|Approve release|Clear stale hold/ }) === null);
  assert.match(view.container.textContent!, /Open the source calibration and use Approve release to finish/);
});

test("the lot and calibration panels show the uncertainty advisory beside readings without changing a verdict", () => {
  const snapshot = data();
  const rows = snapshot.lotContext!.sources[0].readings;
  const verdicts = rows.map(({ overall }) => overall);
  const lotView = render(<Panel data={snapshot} openIssue={() => {}} />);
  const expected = uncertaintyNotes({ results: rows, policy: "step" }, []).advisory;
  assert.equal(Boolean(lotView.queryByRole("note", { name: "Uncertainty advisory" })), expected);
  lotView.unmount();
  const wide = structuredClone(rows[0]);
  wide.models.step.U = [wide.upper - wide.lower, wide.upper - wide.lower];
  snapshot.lotContext!.sources[0].readings = [wide, ...rows.slice(1)];
  const advised = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.ok(advised.getByRole("note", { name: "Uncertainty advisory" }).closest("details"));
  const line = advised.container.querySelector(".uncertainty-line")!;
  assert.match(line.textContent!, /^Uncertainty advisory: .*This changes no verdict\./);
  assert.ok(line.closest("details") === null, "the approver sees the advisory without opening anything");
  assert.ok(line.closest('section[aria-label^="Source calibration "]'));
  assert.deepEqual(
    advised.getAllByRole("cell").filter((cell) => cell.getAttribute("data-label") === "Saved verdict").map((cell) => cell.textContent),
    verdicts,
  );
  advised.unmount();

  const calibration = calibrationData();
  const panel = render(<Panel data={calibration} openIssue={() => {}} />);
  const opener = panel.container.querySelector(".failure-heading .opener")!;
  assert.match(opener.textContent!, /^REF-100G failed calibration on 18 Nov 2026: it was off by /);
  assert.equal(opener.textContent!.split(". ").length, 2, "the opener is two sentences");
  assert.equal(
    Boolean(panel.queryByRole("note", { name: "Uncertainty advisory" })),
    uncertaintyNotes(calibration.report!, calibration.lab.instruments).advisory,
  );
});

test("App binds a lot approval to the displayed evidence, shows a stale refusal and recovers with a fresh read", async () => {
  const displayed = actionable();
  const fresh = actionable();
  Object.assign(fresh.lotContext!, { revision: "e".repeat(64), approval: "current" });
  Object.assign(fresh.lotContext!.sources[0], { approval: "current", approvedSource: true, maySign: undefined });
  let read = displayed;
  const requests: [string, Record<string, unknown> | undefined][] = [];
  let reply: () => Promise<unknown> = async () => {
    throw new Error("Reload the source Look-back and confirm a current hold before second-person approval.");
  };
  const client: Client = {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      if (name === "panelSnapshot") return read as T;
      requests.push([name, payload]);
      return (await reply()) as T;
    },
    async watch() { return async () => {}; },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  const view = render(<App mode="panel" client={client} />);
  fireEvent.click(await view.findByRole("button", { name: /^Approve release for / }));
  await view.findByText(
    "Reload the source Look-back and confirm a current hold before second-person approval. Refresh this lot before trying again.",
  );
  assert.deepEqual(requests, [[
    "signRelease",
    {
      lotId: "GP-26Q4",
      calibrationIssueId: displayed.lotContext!.sources[0].issueId,
      hash: "c".repeat(64),
      revision: "b".repeat(64),
    },
  ]]);
  assert.ok(view.queryByRole("button", { name: /^Approve release for / }) === null, "the refused display is withdrawn");
  read = fresh;
  reply = async () => ({});
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText("Second-person approval is current for the held source calibration.");
  assert.ok(view.queryByRole("alert") === null);
  fireEvent.click(view.getByRole("button", { name: /^Hold for SECOND-FAILURE/ }));
  await waitFor(() => assert.equal(requests.length, 2));
  assert.deepEqual(requests[1], ["holdLot", {
    lotId: "GP-26Q4",
    calibrationIssueId: "19999",
    hash: "d".repeat(64),
    revision: "e".repeat(64),
  }]);
});

const lotReadFailed = "The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot.";
const lotEvidenceChanged = "The evidence changed. Review the refreshed lot.";

for (const [sample, lotId] of [["mass-v3", "GP-26Q4"], ["thermal", "ST-2610"]] as const) {
  for (const [verb, action, original, confirmation] of [
    ["Hold", "holdLot", "none", "Hold recorded for this source. Release needs second-person approval."],
    ["Repair hold", "holdLot", "stale", "Hold recorded for this source. Release needs second-person approval."],
    ["Approve release", "signRelease", "awaiting", "Second-person approval recorded for this source. Release needs current approval of every outstanding cause."],
    ["Clear stale hold", "clearStaleHold", "stale", "Stale hold cleared. No hold remains on this lot."],
  ] as const) {
    for (const recovery of ["failed", "exhausted", "delayed", "invalidated", "replaced", "replaced acknowledgment", "changed evidence", "contradicted"] as const) {
      test(`RC-08 recovery: ${sample} ${verb} with ${recovery} refresh`, async (t) => {
        const before = data(sample, lotId);
        const lot = before.lotContext!;
        const source = lot.sources[0];
        const clear = action === "clearStaleHold";
        const approve = action === "signRelease";
        Object.assign(lot, { held: original !== "none", approval: original, revision: "b".repeat(64) });
        Object.assign(source, {
          heldSource: lot.held, approval: original, hash: clear ? undefined : "c".repeat(64),
          maySign: approve, clearable: clear,
        });
        if (clear) source.readings = [];

        const committed = structuredClone(before);
        const after = committed.lotContext!;
        const current = approve ? "current" : clear ? "none" : "awaiting";
        Object.assign(after, { held: !clear, approval: current, changes: [] });
        Object.assign(after.sources[0], { heldSource: !clear, approval: current, approvedSource: approve, maySign: false });
        if (clear) after.sources = [];
        const changed = structuredClone(committed);
        changed.lotContext!.revision = "e".repeat(64);
        changed.lotContext!.approval = clear ? "none" : "stale";
        for (const entry of changed.lotContext!.sources)
          Object.assign(entry, { hash: "f".repeat(64), approval: "stale", approvedSource: false });

        const calls: string[] = [];
        let invalidate!: () => void;
        let finish!: (value: PanelData) => void;
        let fail!: (cause: Error) => void;
        let acknowledge!: () => void;
        const refresh = new Promise<PanelData>((resolve, reject) => { finish = resolve; fail = reject; });
        let read = Promise.resolve(before);
        const client: Client = {
          async request<T>(name: string, payload?: Record<string, unknown>) {
            calls.push(name);
            if (name === "panelSnapshot") return (await read) as T;
            assert.equal(name, action);
            assert.deepEqual(payload, {
              lotId, calibrationIssueId: source.issueId, revision: lot.revision,
              ...(clear ? {} : { hash: source.hash }),
            });
            read = refresh;
            if (recovery === "replaced acknowledgment")
              await new Promise<void>((resolve) => { acknowledge = resolve; });
            return { lotId, held: !clear, ...(clear ? {} : { approved: approve }) } as T;
          },
          async watch(onChange) { invalidate = onChange; return async () => {}; },
          async notify() {},
          async openIssue() {},
          async openLab() {},
        };
        const view = render(<App mode="panel" client={client} />);
        const button = await view.findByRole("button", { name: new RegExp(`^${verb} `) });
        if (recovery === "exhausted") t.mock.timers.enable({ apis: ["setTimeout"] });
        await act(async () => { fireEvent.click(button); fireEvent.click(button); });
        const expected = ["panelSnapshot", action];
        if (recovery !== "replaced acknowledgment") expected.push("panelSnapshot");
        assert.deepEqual(calls, expected);
        assert.ok(!view.queryByText(confirmation));

        if (recovery === "failed" || recovery === "exhausted") {
          const warning = clear ? PLATFORM_WRITE_ERROR : lotReadFailed;
          const failure = recovery === "failed" ? new Error("The requested evidence is unavailable.")
            : new PlatformReplyError(PLATFORM_READ_ERROR);
          await act(async () => fail(failure));
          if (recovery === "exhausted") {
            for (const delay of [2000, 4000]) {
              assert.ok(!view.queryByText(warning));
              await act(async () => t.mock.timers.tick(delay));
              expected.push("panelSnapshot");
            }
            t.mock.timers.reset();
          }
          assert.ok(view.getByText(warning));
          assert.ok(view.getByText(failure.message));
          assert.ok(!view.queryByText(confirmation));
          read = Promise.resolve(committed);
          await act(async () => { fireEvent.click(view.getByRole("button", { name: "Retry" })); });
          expected.push("panelSnapshot");
        } else if (recovery === "replaced" || recovery === "replaced acknowledgment") {
          read = Promise.resolve(changed);
          let replacementReads = 0;
          const replacement: Client = {
            ...client,
            request<T>(name: string, payload?: Record<string, unknown>) {
              replacementReads++;
              return client.request<T>(name, payload);
            },
          };
          await act(async () => { view.rerender(<App mode="panel" client={replacement} />); });
          await act(async () => invalidate());
          assert.equal(replacementReads, 2, "the replacement can refresh while the old read is pending");
          expected.push("panelSnapshot", "panelSnapshot");
          await act(async () => recovery === "replaced" ? finish(committed) : acknowledge());
          assert.ok(!view.queryByText(lotReadFailed));
          assert.ok(!view.queryByText(confirmation));
          assert.equal((view.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled, false);
        } else {
          if (recovery === "invalidated" || recovery === "contradicted") {
            read = Promise.resolve(recovery === "contradicted" ? before : committed);
            await act(async () => invalidate());
            expected.push("panelSnapshot");
          }
          await act(async () => finish(recovery === "changed evidence" ? changed
            : recovery === "invalidated" ? before : committed));
          assert.ok(view.getByText(recovery === "changed evidence" ? lotEvidenceChanged
            : recovery === "contradicted" ? PLATFORM_WRITE_ERROR : confirmation));
        }

        assert.equal(Boolean(view.queryByText(PLATFORM_WRITE_ERROR)), recovery === "contradicted");
        assert.equal(Boolean(view.queryByText("Current approval covers this source.")),
          approve && recovery !== "changed evidence" && !recovery.startsWith("replaced") && recovery !== "contradicted");
        assert.deepEqual(calls, expected);
      });
    }
  }
}

test("the lot snapshot contract accepts only the explicit authorized correction, staleness and approval flags", () => {
  const snapshot = data();
  const reply = { ok: true, value: snapshot };
  assert.deepEqual(decodeReply(labReplies, "panelSnapshot", reply, undefined), reply);
  const [source] = snapshot.lotContext!.sources;
  Object.assign(source, { heroCorrectionApplied: true, priorApproval: true });
  snapshot.containment = {
    holds: [{
      lotId: "GP-26Q4", held: true, approved: false, maySign: true, gate: "repair",
      released: true, evidenceStale: true, priorApproval: true,
    }],
  };
  assert.deepEqual(decodeReply(labReplies, "panelSnapshot", reply, undefined), reply);

  for (const field of ["heroCorrectionApplied", "priorApproval"] as const)
    for (const invalid of [false, "true"]) {
      Object.assign(source, { [field]: invalid });
      assert.throws(
        () => decodeReply(labReplies, "panelSnapshot", reply, undefined),
        { name: "PlatformReplyError", message: PLATFORM_READ_ERROR },
      );
      Object.assign(source, { [field]: true });
    }
  for (const field of ["evidenceStale", "priorApproval"] as const)
    for (const invalid of [false, "true"]) {
      Object.assign(snapshot.containment!.holds[0], { [field]: invalid });
      assert.throws(
        () => decodeReply(labReplies, "panelSnapshot", reply, undefined),
        { name: "PlatformReplyError", message: PLATFORM_READ_ERROR },
      );
      Object.assign(snapshot.containment!.holds[0], { [field]: true });
    }
});

test("App uses the latest observed lot status, including a localized release ID and delayed refreshes", async () => {
  const done = data();
  const lot = done.lotContext!;
  done.settings.releaseStatus = "Done";
  done.settings.releaseStatusIds = ["10005"];
  Object.assign(lot, { status: "Termin\u00e9", statusId: "10005", revision: "a".repeat(64), releaseBlocked: true });
  Object.assign(lot.sources[0], { approval: "stale", hash: "c".repeat(64) });
  const held = structuredClone(done);
  Object.assign(held.lotContext!, { status: "Held", statusId: "10003", approval: "awaiting", changes: [] });
  Object.assign(held.lotContext!.sources[0], { approval: "awaiting" });
  let read = Promise.resolve(done);
  let invalidate!: () => void;
  const calls: string[] = [];
  const client: Client = {
    async request<T>(name: string) {
      calls.push(name);
      assert.equal(name, "panelSnapshot");
      return await read as T;
    },
    async watch(onChange) { invalidate = onChange; return async () => {}; },
    async notify() { assert.fail("reading lot guidance must not publish"); },
    async openIssue() { assert.fail("reading lot guidance must not open another work item"); },
    async openLab() { assert.fail("reading lot guidance must not open the lab"); },
  };
  const view = render(<App mode="panel" client={client} />);
  const region = await view.findByRole("region", { name: /Release readiness for lot/ });
  assert.match(region.textContent!, /Jira status Termin\u00e9\./);
  assert.equal(
    Array.from(region.querySelectorAll("p")).find((p) => p.textContent?.includes("Escalate to Quality"))?.textContent,
    "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.",
  );
  assert.equal((view.container.textContent!.match(/Escalate to Quality/g) ?? []).length, 1);
  assert.deepEqual(calls, ["panelSnapshot"]);

  let finishOldRead!: (value: PanelData) => void;
  read = new Promise((resolve) => { finishOldRead = resolve; });
  await act(async () => invalidate());
  read = Promise.resolve(held);
  await act(async () => invalidate());
  await act(async () => finishOldRead(done));
  const refreshed = await view.findByRole("region", { name: /Release readiness for lot/ });
  assert.match(refreshed.textContent!, /Jira status Held/);
  assert.doesNotMatch(refreshed.textContent!, /Termin\u00e9|Escalate to Quality|moved back|reopened/i);
  assert.deepEqual(calls, ["panelSnapshot", "panelSnapshot", "panelSnapshot"]);

  const restricted = structuredClone(done);
  Object.assign(restricted.lotContext!, {
    revision: undefined, releaseBlocked: false, approval: "current", changes: [],
  });
  Object.assign(restricted.lotContext!.sources[0], {
    approval: "current", approvedSource: true, readingsUnavailable: true, readings: [], hash: undefined,
  });
  read = Promise.resolve(restricted);
  await act(async () => invalidate());
  assert.match(view.getByRole("region", { name: /Release readiness for lot/ }).textContent!, /Not confirmed/);
  assert.doesNotMatch(view.container.textContent!, /current evidence satisfies the release requirements|Escalate to Quality/);
});


for (const [action, verb, confirmation] of [
  ["signRelease", "Approve release for", "Second-person approval recorded for the current evidence."],
  ["holdLot", "Repair hold on", "Hold recorded. Jira shows a release status. A different person must approve the current evidence."],
] as const) {
  test(`App confirmation for ${verb} follows the refreshed observation of the lot`, async () => {
    const before = calibrationData();
    const lotId = "GP-26Q4";
    before.containment!.holds = [{ lotId, held: true, approved: false, maySign: action === "signRelease" }];
    const after = structuredClone(before);
    Object.assign(after.containment!.holds[0], { approved: action === "signRelease", maySign: false, released: true });
    let snapshot = before;
    const calls: string[] = [];
    const client: Client = {
      async request<T>(name: string) {
        if (name === "onsetCandidates") return { onsetCandidates: [], checkProposals: [] } as T;
        calls.push(name);
        if (name === "panelSnapshot") return snapshot as T;
        assert.equal(name, action);
        snapshot = after;
        return {} as T;
      },
      async watch() { return async () => {}; },
      async notify() {},
      async openIssue() {},
      async openLab() {},
    };
    const view = render(<App mode="panel" client={client} />);
    fireEvent.click(await view.findByRole("button", { name: `${verb} lot ${lotId}` }));
    const notice = await waitFor(() => {
      const line = view.container.querySelector(".status");
      assert.match(line?.textContent ?? "", /^(?:Second-person approval recorded|Hold recorded|Lot held)[. ]/);
      return line!;
    });
    assert.equal(notice.textContent, confirmation);
    assert.deepEqual(calls, ["panelSnapshot", action, "panelSnapshot"]);
  });
}

test("a released lot whose only stale source no longer flags it does not escalate in the App lot view", () => {
  const done = data();
  const lot = done.lotContext!;
  done.settings.releaseStatus = "Done";
  Object.assign(lot, { status: "Done", approval: "stale", revision: "a".repeat(64), releaseBlocked: true, holdRenewalAvailable: true });
  const [source] = lot.sources;
  Object.assign(source, { approval: "stale", hash: undefined, clearable: true, readings: [], approvedSource: false });
  const view = render(
    <>
      <ReleaseBlockers lot={lot} released />
      <Panel data={done} openIssue={() => {}} onLotAction={() => {}} />
    </>,
  );
  assert.ok(!view.container.querySelector('.advisory[data-state="released-stale"]'), "element is absent");
  assert.doesNotMatch(view.container.textContent!, /Escalate to Quality|This lot is in a release status/);
  assert.match(view.container.textContent!, /no longer flags this lot/);
  assert.equal((view.container.querySelector('[data-readiness]') as HTMLElement | null)?.dataset.readiness, "blocked");
  assert.match(view.container.textContent!, /Clear the stale hold from CAL-/);
  assert.ok(view.getByRole("button", { name: `Clear stale hold from ${source.calibrationId} on lot GP-26Q4` }));
});

test("App confirmation for Repair hold uses a retained second-person approval", async () => {
  const before = calibrationData();
  const lotId = "GP-26Q2";
  before.containment!.holds = [{
    lotId, held: true, approved: true, maySign: false, gate: "approved", released: true,
  }];
  const after = structuredClone(before);
  let snapshot = before;
  const calls: string[] = [];
  const client: Client = {
    async request<T>(name: string) {
      if (name === "onsetCandidates") return { onsetCandidates: [], checkProposals: [] } as T;
      calls.push(name);
      if (name === "panelSnapshot") return snapshot as T;
      assert.equal(name, "holdLot");
      snapshot = after;
      return {} as T;
    },
    async watch() { return async () => {}; },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  const view = render(<App mode="panel" client={client} />);
  fireEvent.click(await view.findByRole("button", { name: `Repair hold on lot ${lotId}` }));
  const notice = await view.findByText(/^Hold recorded\. Jira shows a release status\./);
  assert.equal(
    notice.textContent,
    "Hold recorded. Jira shows a release status. Second-person approval is recorded for the current evidence.",
  );
  assert.doesNotMatch(view.container.textContent!, /A different person must approve the current evidence/);
  assert.deepEqual(calls.slice(0, 3), ["panelSnapshot", "holdLot", "panelSnapshot"]);
});
