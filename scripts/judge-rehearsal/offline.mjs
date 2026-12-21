import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import selectors from "./selectors.mjs";
import { checkCorrectionPreview, parseConsequence, parseVerdictCounts, VALIDATOR_REFUSAL_FORMS } from "./lib.mjs";
const ANY_VALIDATOR_REFUSAL = new RegExp(VALIDATOR_REFUSAL_FORMS.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"));
import { samples } from "./offline-samples.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://rehearsal.invalid";
const configurePath = "/configure/index.html";
const lookbackPath = "/lookback/index.html";
const labPath = `${lookbackPath}?mode=lab`;
const done = "Done";
const signer = "account-signer";
const issueSurfaces = new Map([
  ["calibration", { moduleKey: "asfound-lookback", title: "Look-back" }],
  ["instrument", { moduleKey: "asfound-instrument-context", title: "Containment", lozenge: "Instrument" }],
  ["lot", { moduleKey: "asfound-lot-context", title: "Containment", lozenge: "Lot" }],
]);

function locate(surface, matcher) {
  if (matcher.css) return surface.locator(matcher.css);
  if (matcher.text) return surface.getByText(matcher.text, { exact: matcher.exact });
  return surface.getByRole(matcher.role, { name: matcher.name, exact: matcher.exact, level: matcher.level });
}

function button(surface, name) {
  return surface.getByRole("button", { name, exact: true });
}

async function builtAssets() {
  const files = new Map();
  for (const [prefix, directory, names] of [
    ["/configure/", "forge/static/build", ["index.html", "admin.css", "admin.js", "admin-replies.js"]],
    ["/lookback/", "forge/static/lookback", ["index.html", ...(await readdir(join(root, "forge/static/lookback/assets"))).map((name) => `assets/${name}`)]],
  ]) {
    for (const name of names) {
      const type = name.endsWith(".html") ? "text/html" : name.endsWith(".css") ? "text/css" : "text/javascript";
      files.set(prefix + name, { contentType: type, body: await readFile(join(root, directory, name)) });
    }
  }
  return files;
}

// Match the issue display conditions in forge/manifest.yml. The app uses the actual built iframe.
export function issuePage(issue) {
  const kind = issue._props.get("asfound")?.kind;
  const surface = issueSurfaces.get(kind);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${issue.key}</title>
<body style="margin:16px;font:16px system-ui">
<h1>${issue.key}</h1>
${kind === "lot" ? `<button id="status" type="button">Status: ${issue.fields.status.name}</button>
<button id="done" type="button" hidden>Done</button><p role="alert" id="refusal"></p>` : ""}
${surface ? `<button id="reveal" type="button">${surface.title}${surface.lozenge ? ` <span>${surface.lozenge}</span>` : ""}</button>
<iframe title="${surface.title} app" style="border:0;width:100%;height:1000px" hidden></iframe>` : ""}
<script>
  const frame = document.querySelector("iframe");
  if (frame) {
    document.querySelector("#reveal").onclick = () => {
      frame.src = "${lookbackPath}?issue=${issue.key}";
      frame.hidden = false;
    };
  }
  const status = document.querySelector("#status");
  if (status) {
    const done = document.querySelector("#done");
    status.onclick = () => { done.hidden = !done.hidden; };
    done.onclick = async () => {
      done.hidden = true;
      const result = await offlineTransition("${issue.key}");
      status.textContent = "Status: " + result.statusName;
      document.querySelector("#refusal").textContent = result.error ?? "";
      if (!result.error && !frame.hidden) frame.src = frame.src;
    };
  }
</script>`;
}

async function bindBrowser(context, world, projectId, assets, problems, trace, getActor) {
  const issueFor = (key) => [...world.issues.values()].find((issue) => issue.key === key);
  const transition = world.guardedTransitions.find(({ to }) => to.name === done);
  assert.ok(transition, "The fixture must offer a guarded Done transition");
  const transitions = [];
  let queue = Promise.resolve();

  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      const file = assets.get(url.pathname);
      if (file) return route.fulfill(file);
      const browse = /^\/browse\/(OPS-\d+)$/.exec(url.pathname);
      const issue = browse && issueFor(browse[1]);
      if (issue) {
        return route.fulfill({
          contentType: "text/html",
          body: issuePage(issue),
        });
      }
    }
    problems.push(`Unexpected browser request ${url.href}`);
    await route.abort();
  });
  await context.exposeBinding("offlineTransition", async (_source, key) => {
    const issue = issueFor(key);
    assert.ok(issue, `Unknown transition issue ${key}`);
    const start = world.validatorPayloads.length;
    const before = issue.fields.status.name;
    const reply = await world.releasePost(issue.id, transition.id);
    const error = reply.ok ? undefined : JSON.parse(await reply.text()).errorMessages[0];
    const statusName = issue.fields.status.name;
    transitions.push({ code: reply.status, before, statusName, error, validations: world.validatorPayloads.length - start });
    return { statusName, error };
  });
  await context.exposeBinding("offlineBridge", ({ frame }, name, detail) => {
    const url = new URL(frame.url());
    const issue = issueFor(url.searchParams.get("issue"));
    if (name === "enableTheming" || name === "publishRealtimeChannel") return {};
    if (name === "getContext") {
      const moduleKey = url.pathname === configurePath ? "asfound-lab-settings"
        : url.searchParams.get("mode") === "lab" ? "asfound-lab"
        : issueSurfaces.get(issue?._props.get("asfound")?.kind)?.moduleKey;
      assert.ok(moduleKey, `No mounted Forge module at ${url.href}`);
      return {
        moduleKey,
        extension: { project: { id: projectId, key: world.projectKey }, ...(issue ? { issue: { id: issue.id, key: issue.key } } : {}) },
      };
    }
    if (name === "requestTeamworkGraph") {
      return { data: { jiraWorkItemHierarchy: { edges: [], pageInfo: { hasNextPage: false } } } };
    }
    if (name === "navigate") {
      if (detail.target === "module" && detail.moduleKey === "asfound-lab") return labPath;
      const path = detail.target === "issue" ? `/browse/${detail.issueKey}` : detail.url;
      if (/^\/browse\/OPS-\d+$/.test(path) && issueFor(path.slice(8))) return path;
    }
    if (name !== "invoke") {
      const error = `Unexpected Forge bridge call ${name} ${JSON.stringify(detail)}`;
      problems.push(error);
      throw new Error(error);
    }
    const { functionKey, payload } = detail;
    const actor = getActor();
    const reply = queue.then(async () => {
      const result = url.pathname === configurePath
        ? await world.invokeAdmin(functionKey, payload)
        : await world.invokeLab(functionKey, payload, {
          project: { id: projectId },
          ...(issue ? { issue: { id: issue.id, key: issue.key } } : {}),
        }, actor);
      trace.push({ functionKey, payload, actor, ...result });
      return result;
    });
    queue = reply.then(() => undefined, (error) => { problems.push(`Resolver ${functionKey}: ${error.message}`); });
    return reply;
  });
  await context.addInitScript(() => {
    window.__bridge = {
      async callBridge(name, detail) {
        if (name === "subscribeRealtimeChannel") return { unsubscribe: async () => {} };
        const reply = await window.offlineBridge(name, detail);
        if (name === "navigate") window.top.location.assign(reply);
        return reply;
      },
    };
  });
  return transitions;
}

async function rehearse(browser, assets, fixture, sample, dir, run) {
  const { createWorld, PROJECT_ID, TASK_ISSUE_TYPE_ID, LINK_TYPE_ID, MEMBER_ACCOUNT, SITE } = fixture;
  const world = createWorld({
    fixture: "team-managed-workflow.json", projectId: PROJECT_ID, issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard", linkShape: "standard", releaseStatus: done, payloadShape: "string",
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, serviceWorkers: "block", offline: true });
  const problems = [];
  const trace = [];
  let actor = MEMBER_ACCOUNT;
  let step = "browser setup";
  let page;
  try {
    const transitions = await bindBrowser(context, world, PROJECT_ID, assets, problems, trace, () => actor);
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => problems.push(error.message));
    const admin = (matcher) => locate(page, matcher);
    const panel = page.frameLocator("iframe");
    const p = (matcher) => locate(panel, matcher);
    const lab = (matcher) => locate(page, matcher);
    const status = (text) => admin(selectors.admin.statusLine).filter({ hasText: text }).waitFor();
    const shot = (name) => page.screenshot({ path: join(dir, `${run}-${sample.id}-${name}.png`), fullPage: true, animations: "disabled" });
    const calibrationReveal = locate(page, selectors.jira.revealCalibrationPanel[0]);
    const clickLookback = () => calibrationReveal.click();
    const releaseHeading = panel.getByRole("heading", { name: `Lot ${sample.releaseLot}`, exact: true });
    const releaseSource = panel.getByRole("region", { name: `Source calibration ${sample.failure}`, exact: true });
    const sourceAction = (action) => releaseSource.getByRole("button", { name: new RegExp(`^${action} for .+ on lot ${sample.releaseLot}$`) });
    const currentApproval = () => releaseSource.getByText("Current approval covers this source.", { exact: true }).waitFor();
    const latest = (functionKey) => trace.findLast((call) => call.functionKey === functionKey);
    const calibrationHeading = panel.getByRole("heading", { name: `Look-back: ${sample.instrument}`, exact: true });
    let calibrationUrl;
    let lotUrl;
    let notice;
    let originalRun;
    let correctedRun;

    async function clickLotContext() {
      assert.equal(await calibrationReveal.count(), 0, "Lot issues must not have a Look-back control");
      await locate(page, selectors.jira.revealLotContext[0]).click();
      await releaseHeading.waitFor();
    }

    async function openReleaseLot() {
      await p(selectors.panel.reviewContainmentLink).click();
      await button(panel, `Open lot ${sample.releaseLot}`).click();
      await page.waitForURL(lotUrl ?? ((url) => url.pathname.startsWith("/browse/") && url.href !== calibrationUrl));
      lotUrl = page.url();
      await clickLotContext();
    }

    async function openSourceCalibration() {
      await locate(releaseSource, selectors.panel.openSourceCalibrationButton).click();
      await page.waitForURL(calibrationUrl);
      await clickLookback();
    }

    async function checkPanel(expected, customers) {
      await calibrationHeading.waitFor();
      const counts = await p(selectors.panel.verdictCounts).innerText();
      assert.ok(counts.includes(sample.scope), counts);
      const { stillConforms = 0, nowFails = 0, indeterminate = 0 } = parseVerdictCounts(counts);
      const consequence = parseConsequence(await p(selectors.panel.consequence).innerText());
      assert.deepEqual({ stillConforms, nowFails, indeterminate, review: consequence.requireReview }, expected);
      assert.deepEqual(consequence.shippedLetters.sort(), [...customers].sort());
    }

    async function resetSample() {
      await admin(selectors.admin.resetSampleSummary).click();
      await admin(selectors.admin.resetConfirmation).fill("RESET");
      await admin(selectors.admin.resetSampleButton).click();
      await status(/^Sample lab reset\. Settings retained\.$/);
      await admin(selectors.admin.idle).waitFor();
      assert.deepEqual(await world.db.listRecords(SITE), [], "Reset removes all sample mappings");
      assert.deepEqual(await world.db.listMeasurements(SITE), [], "Reset removes all stored measurements");
      assert.deepEqual([...world.issues.keys()], [notice.id], "Only the withdrawn notice remains in Jira");
    }

    async function release(expectSuccess) {
      const count = transitions.length;
      const statusBefore = await locate(page, selectors.jira.statusButton[0]).innerText();
      await locate(page, selectors.jira.statusButton[0]).click();
      await locate(page, selectors.jira.transitionTarget(done)[0]).click();
      if (expectSuccess) {
        await button(page, "Status: Done").waitFor();
        await p(selectors.panel.lotConsequence).filter({ hasText: "Jira status Done." }).waitFor();
      } else {
        await page.getByRole("alert").filter({ hasText: ANY_VALIDATOR_REFUSAL }).waitFor();
      }
      assert.equal(transitions.length, count + 1);
      const actual = transitions.at(-1);
      assert.equal(actual.validations, 1, "The real installed validator must run once");
      assert.equal(actual.code, expectSuccess ? 204 : 400);
      assert.equal(`Status: ${actual.statusName}`, expectSuccess ? "Status: Done" : statusBefore);
    }

    async function preview(expected, suffix) {
      const candidate = panel.locator(`${selectors.panel.onsetCandidateItems.css}:has(time[datetime="${expected.date}"])`)
        .filter({ hasText: "Direct Jira link" }).filter({ hasText: expected.summary });
      const label = await candidate.getByRole("button", { name: /^Open context / }).getAttribute("aria-label");
      assert.ok(label, `No direct-linked candidate for ${expected.date}`);
      const marker = panel.getByRole("button", { name: label.replace("Open context ", "Pin onset to "), exact: true });
      await marker.click();
      await p(selectors.panel.onsetPreviewLabel).filter({ hasText: `Requiring review: ${sample.after.review} to ${expected.review}.` }).waitFor();
      assert.equal(await marker.getAttribute("aria-pressed"), "true");
      const { stillConforms, nowFails, indeterminate } = expected;
      assert.deepEqual(
        parseVerdictCounts(await p(selectors.panel.previewSummary).innerText()),
        { stillConforms, nowFails, indeterminate, notMadeWorse: 0, notAcceptedAtRelease: 0 },
      );
      await p(selectors.panel.previewSummary).getByText(`Applied onset: ${expected.date}.`, { exact: false }).waitFor();
      await shot(`07-${suffix}-preview`);
      await p(selectors.panel.clearPreviewButton).click();
      await p(selectors.panel.onsetPreviewLabel).waitFor({ state: "hidden" });
      await checkPanel(sample.after, sample.customers.after);
    }

    step = "1. Configure and open Look-back";
    await page.goto(origin + configurePath);
    await admin(selectors.admin.pageHeading).waitFor();
    await admin(selectors.admin.projectSelect).selectOption(PROJECT_ID, { timeout: 35000 });
    await admin(selectors.admin.issueTypeSelect).selectOption(TASK_ISSUE_TYPE_ID);
    await admin(selectors.admin.linkTypeSelect).selectOption(LINK_TYPE_ID);
    await admin({ css: "#advanced-settings" }).evaluate((details) => { details.open = true; });
    await admin(selectors.admin.policySelect).selectOption("step");
    await admin(selectors.admin.writeBackSelect).selectOption("system");
    await admin(selectors.admin.releaseStatusInput).fill(done);
    if (sample.csv) {
      assert.equal(await admin(selectors.admin.sampleSelect).isDisabled(), true);
      await admin(selectors.admin.saveButton).click();
      await status("Settings saved.");
      await admin(selectors.admin.sampleSelect).selectOption(sample.id);
      await admin(selectors.admin.createSampleButton).click();
      await admin(selectors.admin.sampleState).filter({ hasText: `${sample.recordCount} sample records ready.` }).waitFor();
      assert.equal(await admin(selectors.admin.prepareButton).isVisible(), false);
      await admin(selectors.admin.installGateButton).click();
      await admin(selectors.admin.idle).waitFor();
      assert.equal(latest("installReleaseGate")?.value?.installed, true, latest("installReleaseGate")?.error);
    } else {
      await admin(selectors.admin.prepareButton).click();
      await status("Guided setup ready. Open the failed calibration to begin.");
      assert.deepEqual(await admin(selectors.admin.setupRailStates).allTextContents(), ["Done", "Done", "Done", "Done"]);
    }
    await shot("01-configure");
    await admin(selectors.admin.openFailedCalibration).click();
    await page.waitForURL(/\/browse\/OPS-\d+$/);
    calibrationUrl = page.url();
    await clickLookback();
    await checkPanel(sample.before, sample.customers.before);
    originalRun = latest("panelSnapshot").value;
    await shot("01-look-back");

    step = "2. Draft notice";
    await p(selectors.panel.reviewContainmentLink).click();
    await button(panel, `Draft notice for lot ${sample.draftLot}`).click();
    const openDraft = p(selectors.panel.openDraftButton);
    await openDraft.waitFor();
    notice = world.issues.get(latest("draftNotice").value.noticeIssueId);
    assert.ok(notice?.key && (await openDraft.innerText()).includes(notice.key));
    const description = JSON.stringify(notice.fields.description);
    assert.match(description, /DRAFT CUSTOMER NOTICE/);
    await shot("02-draft");

    step = "3. First release refusal and original approval";
    await openReleaseLot();
    if (sample.csv) {
      await sourceAction("Hold").click();
      await releaseSource.getByText("A different person needs to approve this source.", { exact: true }).waitFor();
      await page.goto(lotUrl);
      await clickLotContext();
    }
    await release(false);
    await shot("03-refused");
    actor = signer;
    await page.goto(lotUrl);
    await clickLotContext();
    await sourceAction("Approve release").click();
    await currentApproval();
    assert.notEqual(await button(page, /^Status:/).innerText(), "Status: Done");
    await shot("03-approved");
    actor = MEMBER_ACCOUNT;

    step = "4. Preview and import corrected readings";
    await openSourceCalibration();
    await p(selectors.panel.editLabButton).click();
    await lab(selectors.lab.heading).waitFor();
    await lab(selectors.lab.tabs).click();
    if (sample.csv) await lab(selectors.lab.csvContents).fill(sample.csv);
    else await lab(selectors.lab.loadCorrectedExportButton).click();
    await lab(selectors.lab.previewImportButton).click();
    await lab(selectors.lab.amendmentTable).waitFor();
    if (!sample.csv) {
      const rows = await lab(selectors.lab.amendmentTable).locator("tbody tr").evaluateAll((nodes) =>
        Object.fromEntries(nodes.map((row) => {
          const [label, saved, proposed] = [...row.cells].map((cell) => cell.innerText.trim());
          return [label, { saved, proposed }];
        })));
      const preview = checkCorrectionPreview(rows);
      assert.ok(preview.pass, JSON.stringify(preview.observed));
    } else {
      await lab(selectors.lab.amendmentTable).getByRole("row", { name: /Measurements needing review 4 3/ }).waitFor();
    }
    await shot("04-correction-preview");
    await button(page, "Import 2 measurements").click();
    await lab(selectors.lab.statusLine).filter({ hasText: /^Saved\./ }).waitFor();
    assert.equal(trace.filter(({ functionKey }) => functionKey === "saveMeasurements").length, 1);
    assert.equal(latest("saveMeasurements").ok, true, latest("saveMeasurements").error);
    await lab(selectors.lab.returnToFailedCalibration).click();
    await page.waitForURL(calibrationUrl);
    await clickLookback();
    await checkPanel(sample.after, sample.customers.after);
    correctedRun = latest("panelSnapshot").value;
    assert.notEqual(correctedRun.revision, originalRun.revision);
    assert.notEqual(correctedRun.report.hash, originalRun.report.hash);
    await shot("04-corrected");

    step = "5. Second release refusal and draft withdrawal";
    await openReleaseLot();
    await releaseSource.getByText("Review this source again. Its hold or approval is for older evidence.", { exact: true }).waitFor();
    await release(false);
    await shot("05-refused");
    await openSourceCalibration();
    await p(selectors.panel.reviewContainmentLink).click();
    await p(selectors.panel.withdrawDraftButton).click();
    await p(selectors.panel.openWithdrawnDraftButton).filter({ hasText: notice.key }).waitFor();
    assert.ok(notice.fields.labels.includes("asfound-notice-withdrawn"));
    assert.equal(JSON.stringify(notice.fields.description), description);
    await p(selectors.panel.impactRecordLink).click();
    await p(selectors.panel.impactShowRecordSummary).click();
    const withdrawal = p(selectors.panel.impactDocument).locator("section").filter({ hasText: "Withdrawn customer drafts" });
    await withdrawal.waitFor();
    await withdrawal.scrollIntoViewIfNeeded();
    const evidence = await withdrawal.locator("dd").allTextContents();
    assert.deepEqual(evidence, [originalRun.revision, originalRun.report.hash, correctedRun.revision, correctedRun.report.hash]);
    await shot("05-withdrawn-impact");

    step = "6. Repair hold, re-approve and release";
    await openReleaseLot();
    await sourceAction("Repair hold").click();
    await releaseSource.getByText("A different person needs to approve this source.", { exact: true }).waitFor();
    actor = signer;
    await page.goto(lotUrl);
    await clickLotContext();
    await sourceAction("Approve release").click();
    await currentApproval();
    await release(true);
    await shot("06-released");
    actor = MEMBER_ACCOUNT;

    step = "7. Preview linked July onset and clear preview";
    await openSourceCalibration();
    await preview(sample.july, "july");
    if (sample.september) await preview(sample.september, "september");
    assert.equal(world.issueStatus([...world.issues.values()].find((issue) => lotUrl.endsWith(issue.key)).id).name, done);
    await shot("07-cleared");

    step = "8. Edit the withdrawn notice and Reset the used site";
    assert.deepEqual([...notice._props.keys()].sort(), ["asfound-notice", "asfound-notice-withdrawal"]);
    const humanNote = "Quality manager note: retain this withdrawn draft for review.";
    const edited = structuredClone(notice.fields.description);
    edited.content.push({ type: "paragraph", content: [{ type: "text", text: humanNote }] });
    const edit = await world.userTransport(`/rest/api/3/issue/${notice.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { description: edited } }),
    });
    assert.equal(edit.status, 204, "The human edit must be saved before Reset");
    assert.deepEqual(world.issues.get(notice.id).fields.description, edited);
    const retained = structuredClone(world.issues.get(notice.id));
    const oldKeys = new Set([...world.issues.values()].map(({ key }) => key));
    const recordIds = (records) => records.map(({ record }) => `${record.kind}:${record.data.id}`).sort();
    const originalRecords = recordIds(await world.db.listRecords(SITE));
    const settings = await world.db.getSettings(SITE);
    assert.ok(settings, "The used site has saved settings");
    await page.goto(origin + configurePath);
    await resetSample();
    assert.deepEqual(await world.db.getSettings(SITE), settings);
    assert.deepEqual(world.issues.get(notice.id), retained, "Reset preserves the edited draft and its history");
    await shot("08-reset");

    step = "9. Regenerate the sample under fresh Jira keys";
    const sampleSelect = admin(selectors.admin.sampleSelect);
    const guidedSetup = admin(selectors.admin.prepareButton);
    assert.equal(await sampleSelect.inputValue(), sample.id);
    assert.equal(await sampleSelect.isEnabled(), true);
    if (sample.csv) {
      await guidedSetup.waitFor({ state: "hidden" });
      await admin(selectors.admin.createSampleButton).click();
      await admin(selectors.admin.sampleState).filter({
        hasText: /^Sterilisation temperature chain \(fictional\)\. 13 sample records ready\.$/,
      }).waitFor();
      await admin(selectors.admin.idle).waitFor();
      assert.equal(await sampleSelect.isDisabled(), true);
      const massOnly = await admin(selectors.admin.massOnlyControls).all();
      assert.equal(massOnly.length, 7);
      for (const control of massOnly) await control.waitFor({ state: "hidden" });
      await admin(selectors.admin.manualWorkflowSummary).waitFor();
      for (const control of [selectors.admin.saveButton, selectors.admin.checkWorkflowButton,
        selectors.admin.installGateButton, selectors.admin.selfTestButton]) {
        assert.ok(await admin(control).isVisible() && await admin(control).isEnabled(), `${control.name} must be available`);
      }
    } else {
      await guidedSetup.click();
      await status(/^Guided setup ready\. Open the failed calibration to begin\.$/);
      assert.deepEqual(await admin(selectors.admin.setupRailStates).allTextContents(), [done, done, done, done]);
    }
    const recreated = await world.db.listRecords(SITE);
    assert.deepEqual(recordIds(recreated), originalRecords, "The same logical sample records are recreated");
    const newKeys = new Set();
    for (const { issueId, record } of recreated) {
      const issue = world.issues.get(issueId);
      assert.ok(issue && !oldKeys.has(issue.key) && !newKeys.has(issue.key),
        `Expected a fresh and unique Jira key for ${record.data.id}, got ${issue?.key}`);
      newKeys.add(issue.key);
    }
    const failure = recreated.find(({ record }) => record.kind === "calibration" && record.data.id === sample.failure);
    assert.ok(failure, `Set up failed calibration ${sample.failure}`);
    const failureKey = world.issues.get(failure.issueId).key;
    assert.deepEqual(world.issues.get(notice.id), retained, "The rerun preserves the edited draft and its history");
    await shot("09-regenerated");

    step = "10. Run Self-test on the regenerated sample";
    await admin(selectors.admin.selfTestButton).click();
    await status(/^Investigation ready\. Core setup self-test passed\.$/);
    const reference = admin(selectors.admin.selfTestItems).filter({ hasText: "Reference arithmetic: passed" });
    const protection = admin(selectors.admin.optionalItems).filter({ hasText: /^Workflow protection:/ });
    if (sample.csv) {
      await reference.getByText("Build reference matched.", { exact: true }).waitFor();
      await protection.waitFor();
      assert.doesNotMatch(await reference.innerText(), /mass-v3|71 of 71/i);
      assert.doesNotMatch(await protection.innerText(), /Run guided setup/i);
    } else {
      await reference.getByText(/^71 of 71 reference rows match\./).waitFor();
      await protection.getByText("Workflow protection: ready", { exact: true }).waitFor();
    }
    await shot("10-self-test");

    step = "11. Open the regenerated calibration and verify the baseline";
    await button(page, `Open failed calibration ${failureKey}`).click();
    await page.waitForURL(`${origin}/browse/${failureKey}`);
    await clickLookback();
    await checkPanel(sample.before, sample.customers.before);
    const regenerated = latest("panelSnapshot").value;
    const byId = (left, right) => left.id.localeCompare(right.id);
    assert.deepEqual([...regenerated.lab.measurements].sort(byId),
      [...originalRun.lab.measurements].sort(byId), "The rerun restores the original measurement rows");
    if (sample.csv) {
      assert.deepEqual(regenerated.report.results.filter(({ overall }) => overall === "now fails")
        .map(({ measurementId, lot }) => `${measurementId}:${lot}`).sort(),
      ["AC2-02:ST-2608", "AC2-03:ST-2608", "AC2-05:ST-2609", "AC2-08:ST-2610"]);
      assert.ok(regenerated.containment.holds.every(({ held, fictionalHolder }) => !held && !fictionalHolder),
        "A recreated thermal sample has no pre-applied hold");
    }
    await shot("11-regenerated-look-back");

    if (sample.csv) {
      step = "12. Reset recreated thermal and switch the picker back to mass-v3";
      await page.goto(origin + configurePath);
      await admin(selectors.admin.openFailedCalibration).waitFor();
      await admin(selectors.admin.idle).waitFor();
      assert.equal(await sampleSelect.isDisabled(), true, "A ready thermal sample locks the picker");
      await guidedSetup.waitFor({ state: "hidden" });
      await resetSample();
      assert.equal(await sampleSelect.inputValue(), "thermal");
      assert.equal(await sampleSelect.isEnabled(), true);
      await guidedSetup.waitFor({ state: "hidden" });
      await sampleSelect.selectOption({ label: "Mass chain v3 (recommended)" });
      await guidedSetup.waitFor();
      assert.deepEqual(world.issues.get(notice.id), retained, "Both thermal resets preserve the edited draft and its history");
      await shot("12-thermal-switch-to-mass");
    }
    assert.deepEqual(problems, []);
    console.log(`Run ${run} ${sample.id}: full walkthrough and used-site rerun passed (${failureKey})`);
  } catch (error) {
    const screenshot = page && await shotFailure(page, join(dir, `${run}-${sample.id}-failure.png`));
    console.error(JSON.stringify({
      run, sample: sample.id, step, url: page?.url(), screenshot,
      problems, recentCalls: trace.slice(-12).map(({ functionKey, ok, error }) => ({ functionKey, ok, error })),
    }, null, 2));
    throw new Error(`Run ${run}, ${sample.id}, step ${step}: ${error.message}`, { cause: error });
  } finally {
    await context.close();
    world.close();
  }
}

async function shotFailure(page, path) {
  try {
    await page.screenshot({ path, fullPage: true, timeout: 5000 });
    return path;
  } catch (error) {
    return `Capture failed: ${error.message}`;
  }
}

async function main() {
  const scratchParent = await realpath(process.env.REHEARSAL_OFFLINE_SCRATCH ?? tmpdir());
  const fromRoot = relative(await realpath(root), scratchParent);
  assert.ok(fromRoot === ".." || fromRoot.startsWith("../") || fromRoot.startsWith("..\\") || isAbsolute(fromRoot),
    "Set REHEARSAL_OFFLINE_SCRATCH to an existing folder outside the repo");
  const dir = await mkdtemp(join(scratchParent, "asfound-offline-"));
  console.log(`Screenshots: ${dir}`);
  const assets = await builtAssets();
  const fixture = await import("../../forge/dist/forge/test/setup-world.js");
  const installed = process.env.REHEARSAL_PLAYWRIGHT;
  const { chromium } = await import(installed ? pathToFileURL(resolve(installed)).href : "playwright-core");
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.REHEARSAL_CHROMIUM,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  try {
    console.log(`Chromium ${browser.version()}`);
    for (let run = 1; run <= 3; run++) {
      for (const sample of samples) await rehearse(browser, assets, fixture, sample, dir, run);
    }
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
