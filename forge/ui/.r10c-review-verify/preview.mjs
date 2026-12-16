import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { SAMPLES, SAMPLE_V3_EVENTS } from "../../dist/shared/sample-lab.js";
import { rankChecks } from "../../dist/shared/engine.js";
import { sampleRecords } from "../../dist/forge/src/service.js";
import { reportForCalibration } from "../../dist/forge/src/core.js";
import { parseWhatIf } from "../../dist/forge/src/records.js";

const root = path.resolve("forge/static/lookback");
const sample = SAMPLES["mass-v3"];
const records = sampleRecords(sample).map((record, index) => ({ record, issueId: String(10000 + index), issueKey: `LAB-${index + 1}`, ready: true }));
const failure = records.find((entry) => entry.record.kind === "calibration" && entry.record.data.id === sample.failureId);
const mapped = records.find((entry) => entry.record.kind === "instrument" && entry.record.data.id === "BAL-01");
let revision = 1;
const accepted = [];
const proposal = { issueId: mapped.issueId, issueKey: mapped.issueKey, hash: "a".repeat(64), accepted: false, proposal: { instrumentId: "BAL-01", referenceId: "REF-B", at: "2026-11-18T10:00:00.000Z", value: 0.2, U: 0.1, k: 2, lower: -1, upper: 1, point: 100000, source: "Fictional virtual bench reading" } };
function snapshot() {
  const lab = sample.lab();
  lab.calibrations = records.flatMap(({ record }) => record.kind === "calibration" ? [record.data] : []);
  lab.checks = [...(lab.checks ?? []), ...accepted];
  const calibration = lab.calibrations.find((entry) => entry.id === sample.failureId);
  const reports = Object.fromEntries(["step", "linear", "bounded"].map((model) => [model, reportForCalibration(lab, calibration, model)]));
  return { revision: String(revision).padStart(64, "0"), settings: { projectId: "10000", issueTypeId: "10001", linkTypeId: "10002", policy: "step", writeBack: "none", recordsMode: "jira" }, lab, records, failures: [{ id: sample.failureId, issueId: failure.issueId, issueKey: failure.issueKey }], reports, report: reports.step, lookBacks: [{ failureId: sample.failureId, report: reports.step }], lots: [], evidence: [], containment: { holds: records.filter((entry) => entry.record.kind === "lot").map((entry) => ({ lotId: entry.record.data.id, held: false, approved: false, maySign: false })) } };
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1:4897");
    if (url.pathname === "/fixture") {
      let raw = "";
      for await (const part of req) raw += part;
      const { functionKey, payload } = JSON.parse(raw);
      let value;
      if (functionKey.endsWith("Snapshot")) value = snapshot();
      else if (functionKey === "onsetCandidates") value = { onsetCandidates: SAMPLE_V3_EVENTS.map((event, index) => ({ issueKey: `LAB-${90 + index}`, date: event.at, dateSource: "asfound-event", summary: event.summary })), checkProposals: [proposal] };
      else if (functionKey === "whatIf") {
        const { issueId, revision: sourceRevision, ...rawInput } = payload; if (sourceRevision !== snapshot().revision) throw new Error("The lab changed or its revision is missing. Refresh before previewing.");
        if (issueId !== undefined && issueId !== failure.issueId) throw new Error("Wrong fictional failure");
        const input = parseWhatIf(rawInput);
        const saved = snapshot();
        const original = saved.lab.calibrations.find((entry) => entry.id === sample.failureId);
        const calibration = { ...original, ...(input.error === undefined ? {} : { asFound: input.error }) };
        const lab = { ...saved.lab, calibrations: saved.lab.calibrations.map((entry) => entry.id === calibration.id ? calibration : entry) };
        const baseline = reportForCalibration(lab, calibration, "step", input);
        const ranking = input.check ? rankChecks({ ...lab, calibrations: lab.calibrations.filter((entry) => entry.id !== calibration.id) }, baseline.failure, [input.check], "step", calibration, input) : [];
        const report = input.check ? reportForCalibration({ ...lab, checks: [...(lab.checks ?? []), input.check] }, calibration, "step", input) : baseline;
        value = { saved: false, report, ranking };
      } else if (functionKey === "acceptCheckProposal") {
        if (payload.revision !== snapshot().revision || payload.proposalHash !== proposal.hash) throw new Error("Stale fictional proposal");
        accepted.push({ id: `check-${proposal.hash}`, ...proposal.proposal, ...(payload.checkStability ? { assessment: { calibrationId: sample.failureId, checkStability: payload.checkStability } } : {}) });
        proposal.accepted = true;
        revision++;
        value = { report: snapshot().report, revision: snapshot().revision };
      } else throw new Error(`Unexpected fixture action ${functionKey}`);
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, value }));
      return;
    }
    if (url.pathname === "/bridge-fixture.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(await readFile(new URL("./browser-init.js", import.meta.url)));
      return;
    }
    const target = path.resolve(root, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
    if (!target.startsWith(root + path.sep)) throw new Error("Invalid fixture path");
    let data = await readFile(target);
    if (target.endsWith("index.html")) data = data.toString().replace("<head>", '<head><script src="/bridge-fixture.js"></script>');
    res.writeHead(200, { "Content-Type": ({ ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".html": "text/html" })[path.extname(target)] ?? "application/octet-stream" }).end(data);
  } catch (problem) {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: false, error: problem.message }));
  }
});
server.listen(4897, "127.0.0.1", () => console.log("Fictional R10 C preview http://127.0.0.1:4897"));

