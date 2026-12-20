import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import selectors from "./selectors.mjs";
import { checkCorrectionPreview, parseConsequence, parseVerdictCounts, VALIDATOR_REFUSAL } from "./lib.mjs";
import { samples } from "./offline-samples.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://rehearsal.invalid";
const configurePath = "/configure/index.html";
const lookbackPath = "/lookback/index.html";
const labPath = `${lookbackPath}?mode=lab`;
const done = "Done";
const signer = "account-signer";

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

// Only Jira's host controls are simulated here. Look-back lives in the actual built iframe.
function issuePage(issue, isLot) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${issue.key}</title>
<body style="margin:16px;font:16px system-ui">
<h1>${issue.key}</h1>
${isLot ? `<button id="status" type="button">Status: ${issue.fields.status.name}</button>
<button id="done" type="button" hidden>Done</button><p role="alert" id="refusal"></p>` : ""}
<button id="reveal" type="button">Look-back</button>
<iframe title="Look-back app" style="border:0;width:100%;height:1000px" hidden></iframe>
<script>
  const frame = document.querySelector("iframe");
  document.querySelector("#reveal").onclick = () => {
    frame.src = "/lookback/index.html?issue=${issue.key}";
    frame.hidden = false;
  };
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
          body: issuePage(issue, issue._props.get("asfound")?.kind === "lot"),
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
      return {
        moduleKey: url.searchParams.get("mode") === "lab" ? "asfound-lab" : "asfound-panel",
        extension: { project: { id: projectId }, ...(issue ? { issue: { id: issue.id, key: issue.key } } : {}) },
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
    const panel = page.frameLocator('iframe[title="Look-back app"]');
    const p = (matcher) => locate(panel, matcher);
    const lab = (matcher) => locate(page, matcher);
    const status = (text) => admin(selectors.admin.statusLine).filter({ hasText: text }).waitFor();
    const shot = (name) => page.screenshot({ path: join(dir, `${run}-${sample.id}-${name}.png`), fullPage: true, animations: "disabled" });
    const clickLookback = () => locate(page, selectors.jira.revealCalibrationPanel[0]).click();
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

    async function checkPanel(expected, customers) {
      await calibrationHeading.waitFor();
      const counts = await p(selectors.panel.verdictCounts).innerText();
      assert.ok(counts.includes(sample.scope), counts);
      const { stillConforms = 0, nowFails = 0, indeterminate = 0 } = parseVerdictCounts(counts);
      const consequence = parseConsequence(await p(selectors.panel.consequence).innerText());
      assert.deepEqual({ stillConforms, nowFails, indeterminate, review: consequence.requireReview }, expected);
      assert.deepEqual(consequence.shippedLetters.sort(), [...customers].sort());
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
        await page.getByRole("alert").filter({ hasText: VALIDATOR_REFUSAL }).waitFor();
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
    await admin(selectors.admin.policySelect).selectOption("step");
    await admin(selectors.admin.writeBackSelect).selectOption("system");
    await admin(selectors.admin.releaseStatusInput).fill(done);
    if (sample.csv) {
      await admin(selectors.admin.saveButton).click();
      await status("Settings saved.");
      await page.getByRole("combobox", { name: "Sample", exact: true }).selectOption(sample.id);
      await button(page, "Create sample lab").click();
      await admin(selectors.admin.sampleState).filter({ hasText: `${sample.recordCount} sample records ready.` }).waitFor();
      assert.equal(await admin(selectors.admin.prepareButton).isVisible(), false);
      await button(page, "Install release gate").click();
      await page.locator('#admin[aria-busy="false"]').waitFor();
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
    await button(panel, `Open lot ${sample.releaseLot}`).click();
    await page.waitForURL((url) => url.pathname.startsWith("/browse/") && url.href !== calibrationUrl);
    lotUrl = page.url();
    await clickLookback();
    await releaseHeading.waitFor();
    if (sample.csv) {
      await sourceAction("Hold").click();
      await releaseSource.getByText("A different person needs to approve this source.", { exact: true }).waitFor();
      await page.goto(lotUrl);
      await clickLookback();
    }
    await release(false);
    await shot("03-refused");
    actor = signer;
    await page.goto(lotUrl);
    await clickLookback();
    await sourceAction("Approve release").click();
    await currentApproval();
    assert.notEqual(await button(page, /^Status:/).innerText(), "Status: Done");
    await shot("03-approved");
    actor = MEMBER_ACCOUNT;

    step = "4. Preview and import corrected readings";
    await page.goto(calibrationUrl);
    await clickLookback();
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
    await page.goto(lotUrl);
    await release(false);
    await shot("05-refused");
    await page.goto(calibrationUrl);
    await clickLookback();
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
    await page.goto(lotUrl);
    await clickLookback();
    await sourceAction("Repair hold").click();
    await releaseSource.getByText("A different person needs to approve this source.", { exact: true }).waitFor();
    actor = signer;
    await page.goto(lotUrl);
    await clickLookback();
    await sourceAction("Approve release").click();
    await currentApproval();
    await release(true);
    await shot("06-released");
    actor = MEMBER_ACCOUNT;

    step = "7. Preview linked July onset, clear preview and Reset sample lab";
    await page.goto(calibrationUrl);
    await clickLookback();
    await preview(sample.july, "july");
    if (sample.september) await preview(sample.september, "september");
    assert.equal(world.issueStatus([...world.issues.values()].find((issue) => lotUrl.endsWith(issue.key)).id).name, done);
    await shot("07-cleared");
    await page.goto(origin + configurePath);
    await page.locator("#reset-panel summary").click();
    await page.getByRole("textbox", { name: "Type RESET to confirm" }).fill("RESET");
    await button(page, "Reset sample lab").click();
    await status("Sample lab reset. Settings retained.");
    assert.deepEqual(await world.db.listRecords(SITE), []);
    assert.ok(world.issues.get(notice.id)?.fields.labels.includes("asfound-notice-withdrawn"));
    await shot("07-reset");
    assert.deepEqual(problems, []);
    console.log(`Run ${run} ${sample.id}: all seven steps passed`);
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

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
