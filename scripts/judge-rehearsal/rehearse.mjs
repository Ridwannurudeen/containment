#!/usr/bin/env node
// Judge rehearsal: drives the ten quickstart steps in docs/release/judge-guide-final.md against the
// owner's own authorized test Jira site, in a headed Chrome window that reuses an already signed-in
// profile. The script never types credentials. If a login page appears it waits for the owner to sign in.
//
// Usage (PowerShell):
//   $env:REHEARSAL_PROFILE_DIR = "C:\rehearsal-profile"
//   $env:REHEARSAL_SITE = "https://your-test-site.example"
//   $env:REHEARSAL_CONFIGURE_URL = "https://your-test-site.example/...Configure page..."
//   node scripts/judge-rehearsal/rehearse.mjs
//
// See README.md in this folder for the full owner steps, env vars and output format.

import { mkdir, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { selectors, routes } from "./selectors.mjs";
import * as lib from "./lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const outRoot = path.join(__dirname, "out");

// ---------------------------------------------------------------------------
// Configuration and logging

export function readConfig(env) {
  const problems = [];
  const profileDir = env.REHEARSAL_PROFILE_DIR?.trim();
  if (!profileDir) problems.push("REHEARSAL_PROFILE_DIR is required: path to the signed-in browser profile directory.");
  const siteRaw = env.REHEARSAL_SITE?.trim();
  if (!siteRaw) problems.push("REHEARSAL_SITE is required: site URL such as https://your-test-site.example.");
  let site = null;
  if (siteRaw) {
    try {
      site = lib.siteFromUrl(siteRaw);
    } catch (error) {
      problems.push(error.message);
    }
  }
  let configureUrl = env.REHEARSAL_CONFIGURE_URL?.trim() ?? "";
  if (!configureUrl && site && routes.configurePath) configureUrl = new URL(routes.configurePath, site.origin).href;
  if (!configureUrl) {
    problems.push("REHEARSAL_CONFIGURE_URL is required: the full URL of the Containment Configure page on your site (Manage apps > Containment > Configure).");
  } else if (site) {
    try {
      const url = new URL(configureUrl);
      if (url.protocol !== "https:" && url.protocol !== "http:") problems.push("REHEARSAL_CONFIGURE_URL must use http or https.");
      else if (url.hostname.toLowerCase() !== site.host) problems.push("REHEARSAL_CONFIGURE_URL must be on the same host as REHEARSAL_SITE.");
    } catch {
      problems.push("REHEARSAL_CONFIGURE_URL must be a full http(s) URL.");
    }
  }
  const ms = (name, fallback) => {
    const raw = env[name];
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  if (problems.length > 0) {
    const error = new Error(problems.join("\n"));
    error.usage = true;
    throw error;
  }
  return {
    profileDir: path.resolve(profileDir),
    site,
    configureUrl,
    releaseStatus: env.REHEARSAL_RELEASE_STATUS?.trim() || lib.RELEASE_STATUS_DEFAULT,
    project: env.REHEARSAL_PROJECT?.trim() ?? "",
    issueType: env.REHEARSAL_ISSUE_TYPE?.trim() ?? "",
    channel: env.REHEARSAL_CHANNEL?.trim() || "chrome",
    customPreview: ["1", "true", "yes", "on"].includes((env.REHEARSAL_CUSTOM_PREVIEW ?? "").trim().toLowerCase()),
    july14Preview: ["1", "true", "yes", "on"].includes((env.REHEARSAL_JULY14_PREVIEW ?? "").trim().toLowerCase()),
    timeouts: {
      action: ms("REHEARSAL_ACTION_TIMEOUT_MS", 20000),
      load: ms("REHEARSAL_LOAD_TIMEOUT_MS", 45000),
      configureLoad: ms("REHEARSAL_CONFIGURE_TIMEOUT_MS", 120000),
      prepare: ms("REHEARSAL_PREPARE_TIMEOUT_MS", 240000),
      selfTest: ms("REHEARSAL_SELFTEST_TIMEOUT_MS", 120000),
      transition: ms("REHEARSAL_TRANSITION_TIMEOUT_MS", 20000),
      loginWait: ms("REHEARSAL_LOGIN_WAIT_SECONDS", 240) * 1000,
    },
  };
}

const USAGE = [
  "Usage: node scripts/judge-rehearsal/rehearse.mjs",
  "",
  "Required environment variables:",
  "  REHEARSAL_PROFILE_DIR    Browser profile directory already signed in to your test Jira site.",
  "  REHEARSAL_SITE           Site URL, for example https://your-test-site.example",
  "  REHEARSAL_CONFIGURE_URL  URL of the Containment Configure page on that site.",
  "",
  "Optional: REHEARSAL_PROJECT, REHEARSAL_ISSUE_TYPE, REHEARSAL_RELEASE_STATUS, REHEARSAL_CHANNEL,",
  "REHEARSAL_CUSTOM_PREVIEW (1 to exercise Choose two readings on a build that offers it),",
  "REHEARSAL_JULY14_PREVIEW (1 to exercise the optional 14 July preview after release),",
  "REHEARSAL_ACTION_TIMEOUT_MS, REHEARSAL_LOAD_TIMEOUT_MS, REHEARSAL_CONFIGURE_TIMEOUT_MS,",
  "REHEARSAL_PREPARE_TIMEOUT_MS, REHEARSAL_SELFTEST_TIMEOUT_MS, REHEARSAL_TRANSITION_TIMEOUT_MS,",
  "REHEARSAL_LOGIN_WAIT_SECONDS. The browser is always headed.",
].join("\n");

function createLog(site) {
  const lines = [];
  const scrub = (value) => lib.redactHost(String(value ?? ""), site?.host ?? "");
  const log = (message) => {
    const line = `[${new Date().toISOString()}] ${scrub(message)}`;
    lines.push(line);
    console.log(line);
  };
  log.lines = () => lines.join("\n");
  log.scrub = scrub;
  return log;
}

function describeMatcher(matcher) {
  if (!matcher) return "(none)";
  if (matcher.role) return `${matcher.role} ${String(matcher.name)}${matcher.exact ? " (exact)" : ""}`;
  if (matcher.css) return `css ${matcher.css}`;
  if (matcher.text !== undefined) return `text ${String(matcher.text)}`;
  return JSON.stringify(matcher);
}

// ---------------------------------------------------------------------------
// Generic Playwright helpers

function toLocator(frame, matcher) {
  if (!matcher || typeof matcher !== "object") throw new Error("Invalid selector matcher.");
  if (matcher.role) {
    const options = { name: matcher.name };
    if (matcher.exact !== undefined) options.exact = matcher.exact;
    if (matcher.level !== undefined) options.level = matcher.level;
    return frame.getByRole(matcher.role, options);
  }
  if (matcher.css) return frame.locator(matcher.css);
  if (matcher.text !== undefined) return frame.getByText(matcher.text, { exact: matcher.exact ?? false });
  throw new Error("Selector matcher needs role, css or text.");
}

const q = (frame, matcher) => toLocator(frame, matcher).first();
const asArray = (value) => (Array.isArray(value) ? value : [value]);
const compact = (value, max = 320) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Normalises each raw UI text item with a unary callback so Array.map never passes its index as max. */
export const compactItems = (items) =>
  (Array.isArray(items) ? items : items === null || items === undefined ? [] : [items]).map((item) => compact(item)).filter(Boolean);

async function waitFor(page, predicate, timeoutMs, label, interval = 250) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let result;
    try {
      result = await predicate();
    } catch {
      result = undefined;
    }
    if (result) return result;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${label}.`);
    }
    await page.waitForTimeout(interval).catch(() => {});
  }
}

async function isNotebookFrame(frame) {
  try {
    return (await frame.locator("main.notebook").count()) > 0;
  } catch {
    return false;
  }
}

async function framesFor(page, scope) {
  const frames = page.frames();
  if (scope === "all") return frames;
  const out = [];
  for (const frame of frames) {
    const notebook = await isNotebookFrame(frame);
    if (scope === "app" && notebook) out.push(frame);
    if (scope === "jira" && !notebook) out.push(frame);
  }
  return out;
}

/**
 * Reads one frame's visible text in a single in-frame evaluate, so the app check and the read cannot
 * race a re-render. App documents return "": the notebook (main.notebook), its pre-mount shell (title
 * "Lab notebook", forge/ui/index.html:6) and the Configure page (#admin). Frames on another host,
 * such as the Forge app iframes, return "" too.
 */
async function jiraFrameText(frame, site) {
  let host = "";
  try {
    host = new URL(frame.url()).hostname.toLowerCase();
  } catch {
    host = "";
  }
  if (host && host !== site.host) return "";
  return frame
    .evaluate(() => {
      if (document.querySelector("main.notebook, #admin") || document.title === "Lab notebook") return "";
      return document.body ? document.body.innerText : "";
    })
    .catch(() => "");
}

async function readJiraLines(page, site) {
  const texts = await Promise.all(page.frames().map((frame) => jiraFrameText(frame, site)));
  return linesOf(texts.join("\n"));
}

async function findVisibleOn(page, frames, matchers, timeoutMs, description, { requireEnabled = false } = {}) {
  const deadline = Date.now() + timeoutMs;
  const list = asArray(matchers);
  for (;;) {
    for (const frame of frames) {
      for (const matcher of list) {
        try {
          const locator = toLocator(frame, matcher);
          if ((await locator.count()) === 0) continue;
          const first = locator.first();
          if (!(await first.isVisible().catch(() => false))) continue;
          if (requireEnabled) {
            const disabled = await first.isDisabled().catch(() => false);
            const aria = await first.getAttribute("aria-disabled").catch(() => null);
            if (disabled || aria === "true") continue;
          }
          return { frame, matcher, locator: first };
        } catch {
          // Frame detached or locator unsupported: try the next one.
        }
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${description}. Tried: ${list.map(describeMatcher).join("; ")}.`);
    }
    await page.waitForTimeout(200).catch(() => {});
  }
}

async function tryFindVisibleOn(page, frames, matchers, timeoutMs) {
  try {
    return await findVisibleOn(page, frames, matchers, timeoutMs, "optional control");
  } catch {
    return null;
  }
}

async function findInFrame(page, frame, matchers, timeoutMs, description, options) {
  return findVisibleOn(page, [frame], matchers, timeoutMs, description, options);
}

async function assertEnabled(page, frame, target, description) {
  const deadline = Date.now() + 4000;
  for (;;) {
    const disabled = await target.locator.isDisabled().catch(() => false);
    const aria = await target.locator.getAttribute("aria-disabled").catch(() => null);
    if (!disabled && aria !== "true") return;
    if (Date.now() >= deadline) {
      const reasons = (await frame.locator("p.gate-reason").allInnerTexts().catch(() => [])).map((item) => compact(item)).filter(Boolean);
      throw new Error(`${description} is disabled${reasons.length ? `: ${reasons.join(" ")}` : "."}`);
    }
    await page.waitForTimeout(150).catch(() => {});
  }
}

async function clickTarget(page, target, timeoutMs, description) {
  await waitFor(
    page,
    async () => {
      if (!(await target.locator.isVisible().catch(() => false))) return false;
      const disabled = await target.locator.isDisabled().catch(() => false);
      const aria = await target.locator.getAttribute("aria-disabled").catch(() => null);
      return !disabled && aria !== "true";
    },
    timeoutMs,
    `${description} to become enabled`,
  );
  await target.locator.click({ timeout: timeoutMs });
}

/** Clicks and reports whether a new tab opened or the same tab changed URL. */
async function clickAndFollow(context, page, locator, timeoutMs = 15000) {
  const beforeUrl = page.url();
  const beforePages = context.pages();
  await locator.click();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const newPage = context.pages().find((candidate) => !beforePages.includes(candidate));
    if (newPage) {
      await newPage.waitForLoadState("domcontentloaded", { timeout: timeoutMs }).catch(() => {});
      return { page: newPage, isNew: true };
    }
    if (page.url() !== beforeUrl) {
      await page.waitForLoadState("domcontentloaded", { timeout: timeoutMs }).catch(() => {});
      return { page, isNew: false };
    }
    await page.waitForTimeout(150).catch(() => {});
  }
  return { page, isNew: false };
}

function assertOnSite(url, site) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("The browser left the site URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("The browser left http(s).");
  if (parsed.hostname.toLowerCase() !== site.host) {
    throw new Error(`Refusing to continue: the browser is on ${lib.maskHost(parsed.hostname)}, not on REHEARSAL_SITE.`);
  }
}

async function looksLikeLogin(page) {
  for (const frame of page.frames()) {
    let frameHost = "";
    try {
      frameHost = new URL(frame.url()).hostname.toLowerCase();
    } catch {
      frameHost = "";
    }
    if (frameHost === "id.atlassian.com" || frameHost.endsWith(".id.atlassian.com") || frameHost === "accounts.atlassian.com") return true;
    try {
      const password = frame.locator("input[type='password']");
      if ((await password.count()) > 0 && (await password.first().isVisible().catch(() => false))) return true;
      const heading = frame.getByRole("heading", { name: /^(Log in|Sign in)/i });
      if ((await heading.count()) > 0 && (await heading.first().isVisible().catch(() => false))) return true;
    } catch {
      // Ignore frames that are navigating.
    }
  }
  return false;
}

async function ensureSignedIn(page, config, log) {
  if (!(await looksLikeLogin(page))) return;
  log("A login page appeared. Sign in manually in the open browser window; the rehearsal never types credentials and will continue once the site loads.");
  const deadline = Date.now() + config.timeouts.loginWait;
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000).catch(() => {});
    if (!(await looksLikeLogin(page))) {
      log("Login page cleared; continuing.");
      return;
    }
  }
  throw new Error("Login required. The browser profile is not signed in. Sign in manually in the open browser window once, close it, and run the rehearsal again.");
}

async function gotoSite(page, url, config, log) {
  assertOnSite(url, config.site);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: config.timeouts.load });
  await ensureSignedIn(page, config, log);
  let currentHost = "";
  try {
    currentHost = new URL(page.url()).hostname.toLowerCase();
  } catch {
    currentHost = "";
  }
  if (currentHost !== config.site.host) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: config.timeouts.load });
    await ensureSignedIn(page, config, log);
  }
  assertOnSite(page.url(), config.site);
}

async function settleAdoptedPage(page, config, log) {
  await waitFor(
    page,
    async () => {
      try {
        return Boolean(new URL(page.url()).hostname);
      } catch {
        return false;
      }
    },
    config.timeouts.load,
    "the new page to start loading",
  );
  await page.waitForLoadState("domcontentloaded", { timeout: config.timeouts.load }).catch(() => {});
  await ensureSignedIn(page, config, log);
  let host = "";
  try {
    host = new URL(page.url()).hostname.toLowerCase();
  } catch {
    host = "";
  }
  if (host !== config.site.host) await page.waitForTimeout(1200).catch(() => {});
  assertOnSite(page.url(), config.site);
}

async function frameKind(frame, kind) {
  try {
    if (kind === "admin") return (await frame.locator("#admin #settings-form").count()) > 0;
    if ((await frame.locator("main.notebook").count()) === 0) return false;
    if (kind === "notebook") return true;
    const headings = await frame.locator("main.notebook h1").allInnerTexts();
    const heading = compact(headings[0] ?? "");
    if (kind === "calibration") return heading === "Look-back: REF-100G";
    if (kind === "lot") return heading === "Lot GP-26Q4";
    if (kind === "lab") return heading === "Lab";
    return false;
  } catch {
    return false;
  }
}

async function findFrameNow(page, kind) {
  for (const frame of page.frames()) {
    if (await frameKind(frame, kind)) return frame;
  }
  return null;
}

async function findFrame(page, kind, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await findFrameNow(page, kind);
    if (found) return found;
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(250).catch(() => {});
  }
}

async function notebookErrorState(page) {
  for (const frame of page.frames()) {
    if (!(await isNotebookFrame(frame))) continue;
    try {
      const heading = compact((await frame.locator("main.notebook h1").first().innerText().catch(() => "")));
      if (/No failed calibration on this item|The Jira context could not be loaded|Saved assessment unavailable/i.test(heading)) {
        const text = compact(await frame.locator("main.notebook").innerText().catch(() => ""));
        return { heading, text };
      }
    } catch {
      // Ignore navigating frames.
    }
  }
  return null;
}

async function openNotebookPanel(page, kind, config, log, revealMatchers) {
  let frame = await findFrameNow(page, kind);
  if (!frame && kind === "notebook") frame = await findFrameNow(page, kind);
  if (frame) return frame;
  frame = await findFrame(page, kind, Math.min(7000, config.timeouts.load));
  if (frame) return frame;
  const error = await notebookErrorState(page);
  if (error) throw new Error(`The app panel shows "${error.heading}": ${error.text.slice(0, 300)}`);
  const reveal = asArray(revealMatchers ?? []).filter(Boolean);
  for (const matcher of reveal) {
    const hit = await tryFindVisibleOn(page, await framesFor(page, "jira"), [matcher], 1500);
    if (!hit) continue;
    log(`Opening the ${kind} panel with Jira control: ${describeMatcher(matcher)}`);
    await hit.locator.click({ timeout: config.timeouts.action }).catch(() => {});
    frame = await findFrame(page, kind, 6000);
    if (frame) return frame;
  }
  frame = await findFrame(page, kind, config.timeouts.load);
  if (frame) return frame;
  const finalError = await notebookErrorState(page);
  if (finalError) throw new Error(`The app panel shows "${finalError.heading}": ${finalError.text.slice(0, 300)}`);
  const field = kind === "lot" ? "revealLotContext" : kind === "calibration" ? "revealCalibrationPanel" : null;
  throw new Error(`The ${kind} app panel did not appear.${field ? ` If your Jira needs a click to open it, adjust selectors.jira.${field} in selectors.mjs.` : ""}`);
}

export async function openAdminFrame(page, config, log) {
  const admin = await findFrame(page, "admin", config.timeouts.load);
  if (!admin) {
    if (await looksLikeLogin(page)) {
      await ensureSignedIn(page, config, log);
      return openAdminFrame(page, config, log);
    }
    throw new Error("The Containment Configure page did not appear. Check REHEARSAL_CONFIGURE_URL points at the app's Configure page (Lab settings).");
  }
  const loaded = await waitFor(
    page,
    async () => {
      const problem = await admin.locator("#problem").evaluate((el) => (el.hidden ? "" : el.innerText.replace(/\s+/g, " ").trim())).catch(() => "");
      if (problem) return { problem };
      const fieldsEnabled = await admin.locator("#settings-fields").evaluate((el) => !el.disabled).catch(() => false);
      const statusText = compact(await admin.locator("#status").innerText().catch(() => ""));
      if (fieldsEnabled || (statusText && !/^Loading lab settings/i.test(statusText) && !/(?:^|\s)Retrying in \d+ s…$|^(?:Preparing lab storage for first use:|Finishing lab storage setup\.)/i.test(statusText))) return { ok: true };
      return null;
    },
    config.timeouts.configureLoad,
    "the Configure page to finish loading",
    500,
  );
  if (loaded.problem) throw new Error(`Configure reported: ${loaded.problem}`);
  return admin;
}

async function scrollFrameIntoView(frame) {
  try {
    const element = await frame.frameElement();
    await element.evaluate((node) => node.scrollIntoView({ block: "start" }));
  } catch {
    // Not fatal for screenshots or readings.
  }
}

async function allVisibleText(page) {
  const chunks = [];
  for (const frame of page.frames()) {
    try {
      chunks.push(await frame.locator("body").innerText({ timeout: 1000 }));
    } catch {
      // Frame navigating.
    }
  }
  return chunks.join("\n");
}

async function waitForPageText(page, pattern, timeoutMs, label) {
  return waitFor(
    page,
    async () => {
      const text = await allVisibleText(page);
      return pattern.test(text) ? text : null;
    },
    timeoutMs,
    label ?? `visible text matching ${pattern}`,
  );
}

async function readVisibleAlerts(frame) {
  try {
    const texts = await frame.locator("[role='alert'], .problem").evaluateAll((nodes) =>
      nodes
        .filter((node) => node.getClientRects().length > 0)
        .map((node) => (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim())
        .filter(Boolean),
    );
    return texts.join(" ");
  } catch {
    return "";
  }
}

/** New alert text compared with a baseline taken before an action. */
function newAlertText(before, now) {
  if (!now) return "";
  if (!before) return now;
  if (now === before) return "";
  if (now.startsWith(before)) return now.slice(before.length).trim();
  if (now.includes(before)) return now.replace(before, "").replace(/\s+/g, " ").trim();
  return now;
}

async function screenshot(state, ctx, label, page = state.page) {
  const filename = `${String(ctx.step).padStart(2, "0")}-${label}.png`;
  const filePath = path.join(state.outDir, filename);
  try {
    await page.screenshot({ path: filePath, fullPage: true, timeout: 20000 });
  } catch {
    try {
      await page.screenshot({ path: filePath, fullPage: false, timeout: 20000 });
    } catch (error) {
      state.log(`Screenshot ${filename} failed: ${error.message}`);
      return null;
    }
  }
  ctx.screenshots.push(filename);
  if (!ctx.screenshot) ctx.screenshot = filename;
  return filename;
}

// ---------------------------------------------------------------------------
// App readers

async function readLookBackPanel(panel, now = () => Date.now()) {
  const verdictText = await q(panel, selectors.panel.verdictCounts).innerText();
  const verdicts = lib.parseVerdictCounts(verdictText);
  // Capture the first valid visible verdict immediately, before the slower lots and evidence reads.
  const verdictObservedAt = lib.hasVerdictCounts(verdicts) ? now() : null;
  const consequenceText = await q(panel, selectors.panel.consequence).innerText();
  const rows = await toLocator(panel, selectors.panel.lotsTable)
    .locator("tbody tr")
    .evaluateAll((trs) => trs.map((tr) => Array.from(tr.querySelectorAll("th, td")).map((cell) => (cell.innerText || "").trim())));
  const consequence = lib.parseConsequence(consequenceText);
  const lots = lib.parseLotsTable(rows);
  const measurements = lib.parseMeasurementTotal(verdictText);
  return { verdictText, consequenceText, verdicts, consequence, lots, inScope: lib.sumLotMeasurements(lots), measurements, verdictObservedAt };
}

async function readEvidenceHash(panel) {
  const details = panel.locator("details.assumptions");
  if ((await details.count().catch(() => 0)) === 0) return { hash: null, stored: [], assumptions: "" };
  const isOpen = await details.first().evaluate((el) => el.open).catch(() => false);
  if (!isOpen) await details.first().locator("summary").first().click({ timeout: 5000 }).catch(() => {});
  const hashText = await details.first().locator("p.hash").first().innerText().catch(() => "");
  const stored = await panel
    .locator("section.stored-evidence details > summary")
    .allInnerTexts()
    .catch(() => []);
  const assumptions = compact(await details.first().innerText().catch(() => ""), 500);
  return { hash: lib.parseEvidenceHash(hashText), stored: stored.map((item) => compact(item)).filter(Boolean), assumptions };
}

async function readLotPanel(lotPanel) {
  const headerText = await q(lotPanel, selectors.panel.lotHeader).innerText();
  const consequenceText = await q(lotPanel, selectors.panel.lotConsequence).innerText();
  const sourceTexts = await toLocator(lotPanel, selectors.panel.lotSources)
    .evaluateAll((sections) => sections.map((section) => section.innerText));
  return {
    status: lib.parseJiraStatus(consequenceText),
    consequenceText,
    headerText,
    sourceTexts,
    allText: [headerText, ...sourceTexts].join("\n"),
  };
}

async function refreshLotPanel(state) {
  const { config, log } = state;
  await state.page.reload({ waitUntil: "domcontentloaded", timeout: config.timeouts.load }).catch(() => {});
  await ensureSignedIn(state.page, config, log);
  assertOnSite(state.page.url(), config.site);
  const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
  const info = await readLotPanel(lotPanel);
  return { panel: lotPanel, ...info };
}

// ---------------------------------------------------------------------------
// Jira release transition

function linesOf(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

async function attemptReleaseTransition(state, ctx, { currentStatus, point, shot }) {
  const { config, log } = state;
  const page = state.page;
  const baselineLines = new Set(await readJiraLines(page, config.site));

  const openerMatchers = [...selectors.jira.statusButton];
  if (currentStatus) openerMatchers.push(...selectors.jira.currentStatusButton(currentStatus));
  const opener = await findVisibleOn(page, await framesFor(page, "jira"), openerMatchers, config.timeouts.action, "Jira status control on the lot issue");
  await opener.locator.click({ timeout: config.timeouts.action });

  const targetMatchers = selectors.jira.transitionTarget(config.releaseStatus);
  const target = await findVisibleOn(page, await framesFor(page, "jira"), targetMatchers, 10000, `Jira transition option "${config.releaseStatus}"`);
  await target.locator.click({ timeout: config.timeouts.action });
  await page.waitForTimeout(700);

  let dialogSeen = false;
  const dialog = await tryFindVisibleOn(page, await framesFor(page, "jira"), selectors.jira.dialog, 1200);
  if (dialog) {
    dialogSeen = true;
    const confirm = await tryFindVisibleOn(page, [dialog.locator], selectors.jira.confirmTransition(config.releaseStatus), 2500);
    if (confirm) {
      await confirm.locator.click({ timeout: config.timeouts.action }).catch((error) => log(`Transition confirm click warning: ${compact(error.message)}`));
    } else {
      log("A transition dialog opened but no confirm button matched; still watching for a refusal or a status change.");
    }
  }

  const newLines = new Set();
  const collectNewLines = async () => {
    for (const line of await readJiraLines(page, config.site)) {
      if (!baselineLines.has(line)) newLines.add(line);
    }
  };

  // Phase 1: watch Jira's own text for a refusal signal, or the live lot panel for the release status.
  const refusalWindow = Math.min(config.timeouts.transition, 6000);
  const refusalDeadline = Date.now() + refusalWindow;
  let liveReleaseStatus = null;
  let refusalSignal = false;
  let observedAt = null;
  while (Date.now() < refusalDeadline) {
    await collectNewLines();
    const observedSignal = lib.extractRefusalMessage([...newLines].join("\n"));
    if (observedSignal.classification !== "none") {
      refusalSignal = true;
      if (observedSignal.classification === "validator" && observedAt === null) observedAt = state.now();
      break;
    }
    const lotFrame = await findFrameNow(page, "lot");
    const observed = lotFrame ? await readLotPanel(lotFrame).catch(() => null) : null;
    if (lib.sameStatus(observed?.status, config.releaseStatus)) {
      liveReleaseStatus = observed.status;
      break;
    }
    await page.waitForTimeout(200).catch(() => {});
  }
  // Jira can render a second flag, for example a permission or timeout message, a poll after the first
  // refusal line. Wait briefly and read once more so that line can veto a validator refusal.
  if (refusalSignal) {
    await page.waitForTimeout(1500).catch(() => {});
    await collectNewLines();
  }
  // Captures any Jira flag or dialog before the reload below clears it.
  if (shot) await screenshot(state, ctx, shot);

  // Phase 2: always reload the lot panel and read the real Jira status before deciding anything.
  let statusAfter = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const refreshed = await refreshLotPanel(state).catch(() => null);
    if (refreshed?.status) {
      statusAfter = refreshed.status;
      if (lib.sameStatus(statusAfter, config.releaseStatus)) break;
      if (currentStatus && !lib.sameStatus(statusAfter, currentStatus)) break;
    }
    if (attempt === 0) await page.waitForTimeout(1500).catch(() => {});
  }
  statusAfter = statusAfter ?? liveReleaseStatus;

  const decision = lib.decideTransition({
    newLines: [...newLines],
    statusAfter,
    releaseStatus: config.releaseStatus,
    waitedSeconds: Math.round(refusalWindow / 1000),
  });
  return { ...decision, statusAfter, dialogSeen, point, observedAt };
}

function recordRefusal(ctx, refusal) {
  ctx.refusal = { classification: refusal.classification, message: refusal.message };
  ctx.refusals.push({
    classification: refusal.classification,
    message: refusal.message,
    outcome: refusal.outcome,
    statusAfter: refusal.statusAfter ?? null,
    point: refusal.point,
    signals: refusal.signals ?? [],
  });
}

// ---------------------------------------------------------------------------
// Browser UI operations (the only code that touches Playwright)

async function findScopedButton(page, row, name, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await row.count()) > 0) {
        const buttons = row.getByRole("button", { name });
        if ((await buttons.count()) > 0) {
          const first = buttons.first();
          if (await first.isVisible().catch(() => false)) return first;
        }
      }
    } catch {
      // The row or panel is still rendering.
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${description} in the GP-26Q2 row.`);
    }
    await page.waitForTimeout(200).catch(() => {});
  }
}

export function createBrowserUi() {
  return {
    screenshot: (state, ctx, label, page) => screenshot(state, ctx, label, page),

    async openConfigure(state) {
      const { config, log } = state;
      await gotoSite(state.page, config.configureUrl, config, log);
      const admin = await openAdminFrame(state.page, config, log);
      const heading = compact(await q(admin, selectors.admin.pageHeading).innerText().catch(() => ""));
      const problemHidden = await admin.locator(selectors.admin.problem.css).evaluate((el) => el.hidden).catch(() => false);
      const fieldsEnabled = await admin.locator("#settings-fields").evaluate((el) => !el.disabled).catch(() => false);
      return { heading, problemHidden, fieldsEnabled };
    },

    async previewInvestigation(state) {
      const { config, log } = state;
      const admin = await openAdminFrame(state.page, config, log);
      const investigationButton = await findInFrame(state.page, admin, selectors.preview.investigationButton, config.timeouts.action, "Preview the investigation button");
      await clickTarget(state.page, investigationButton, config.timeouts.action, "Preview the investigation");
      return waitFor(
        state.page,
        async () => {
          const visible = await admin.locator(selectors.preview.report.css).evaluate((el) => !el.hidden).catch(() => false);
          if (!visible) return null;
          const figures = compact(await q(admin, selectors.preview.figures).innerText().catch(() => ""), 400);
          if (!figures.includes("still conforms") || !figures.includes("requiring review")) return null;
          const notice = compact(await q(admin, selectors.preview.notice).innerText().catch(() => ""), 400);
          const heading = compact(await q(admin, selectors.preview.heading).innerText().catch(() => ""), 120);
          const consequenceText = compact(await q(admin, selectors.preview.consequence).innerText().catch(() => ""), 500);
          const evidenceText = await admin.locator(selectors.preview.evidence.css).evaluate((el) => el.textContent ?? "").catch(() => "");
          if (!heading.includes("Look-back") || !evidenceText.includes("Evidence hash")) return null;
          return { notice, heading, figures, consequenceText, evidenceHash: lib.parseEvidenceHash(evidenceText), evidenceText };
        },
        60000,
        "the in-memory Preview the investigation result",
      );
    },

    async previewCorrection(state) {
      const { config, log } = state;
      const admin = await openAdminFrame(state.page, config, log);
      const correctionButton = await findInFrame(state.page, admin, selectors.preview.correctionButton, config.timeouts.action, "Preview the correction button");
      await clickTarget(state.page, correctionButton, config.timeouts.action, "Preview the correction");
      return waitFor(
        state.page,
        async () => {
          const table = toLocator(admin, selectors.preview.correctionTable).first();
          if ((await table.count().catch(() => 0)) === 0) return null;
          const caption = compact(await table.locator("caption").first().innerText().catch(() => ""), 200);
          if (!caption.includes("GP-BAL01-03") || !caption.includes("GP-BAL01-20")) return null;
          const rows = await table.locator("tbody tr").evaluateAll((trs) =>
            trs.map((tr) => Array.from(tr.querySelectorAll("th, td")).map((cell) => (cell.innerText || "").trim())),
          );
          if (rows.length < 8) return null;
          const notice = compact(await q(admin, selectors.preview.notice).innerText().catch(() => ""), 400);
          const summary = await admin.locator(selectors.preview.correctionSummaryItems.css).allInnerTexts().catch(() => []);
          if (summary.length === 0) return null;
          const evidenceText = await admin.locator(selectors.preview.evidence.css).evaluate((el) => el.textContent ?? "").catch(() => "");
          return { notice, rows, summary, evidenceText, caption };
        },
        60000,
        "the in-memory Preview the correction result",
      );
    },

    async exerciseCustomPreview(state) {
      const { config, log } = state;
      const admin = await openAdminFrame(state.page, config, log);
      let summaryButton;
      try {
        summaryButton = await findInFrame(state.page, admin, selectors.preview.exchangeSummary, 5000, "Choose two readings control");
      } catch {
        throw new Error('REHEARSAL_CUSTOM_PREVIEW is enabled but the Preview the correction result has no "Choose two readings" control. Use a build with the custom correction preview or leave the flag unset.');
      }
      await summaryButton.locator.click({ timeout: config.timeouts.action });
      const first = await findInFrame(state.page, admin, selectors.preview.firstReadingSelect, 5000, "First reading selector");
      const second = await findInFrame(state.page, admin, selectors.preview.secondReadingSelect, 5000, "Second reading selector");
      const recalculate = await findInFrame(state.page, admin, selectors.preview.recalculateExchangeButton, 5000, "Recalculate exchange button");
      const canonical = await findInFrame(state.page, admin, selectors.preview.useCanonicalExampleButton, 5000, "Use canonical example button");
      await waitFor(
        state.page,
        async () => (await first.locator.locator('option[value="GP-BAL01-03"]').count().catch(() => 0)) > 0,
        15000,
        "the reading choices in Choose two readings",
      );

      const readComparison = async () => {
        const table = toLocator(admin, selectors.preview.correctionTable).first();
        let caption = "";
        let rows = [];
        if ((await table.count().catch(() => 0)) > 0) {
          caption = compact(await table.locator("caption").first().innerText().catch(() => ""), 200);
          rows = await table.locator("tbody tr").evaluateAll((trs) =>
            trs.map((tr) => Array.from(tr.querySelectorAll("th, td")).map((cell) => (cell.innerText || "").trim())),
          );
        }
        const summary = await admin.locator(selectors.preview.correctionSummaryItems.css).allInnerTexts().catch(() => []);
        const evidenceText = await admin.locator(selectors.preview.evidence.css).evaluate((el) => el.textContent ?? "").catch(() => "");
        const feedback = compact(await q(admin, selectors.preview.exchangeStatus).innerText().catch(() => ""), 200);
        const alert = compact(await q(admin, selectors.preview.exchangeAlert).innerText().catch(() => ""), 200);
        return { caption, rows, summary, evidenceText, feedback, alert };
      };

      const runExchange = async (secondId, description) => {
        await first.locator.selectOption("GP-BAL01-03", { timeout: config.timeouts.action });
        await waitFor(
          state.page,
          async () => (await second.locator.locator(`option[value="${secondId}"]`).count().catch(() => 0)) > 0,
          10000,
          `the second reading ${secondId} to be offered`,
        );
        await second.locator.selectOption(secondId, { timeout: config.timeouts.action });
        await clickTarget(state.page, recalculate, config.timeouts.action, "Recalculate exchange");
        return waitFor(
          state.page,
          async () => {
            const observed = await readComparison();
            if (observed.alert) return { ...observed, error: observed.alert };
            if (!observed.caption.includes(`GP-BAL01-03 ↔ ${secondId}`)) return null;
            if (!observed.feedback.includes(`Exchange ready: GP-BAL01-03 ↔ ${secondId}.`)) return null;
            return observed;
          },
          60000,
          `the ${description} exchange preview`,
        );
      };

      const control = await runExchange("GP-BAL01-18", "control GP-BAL01-03 to 18");
      if (control.error) throw new Error(`Choose two readings control exchange failed: ${control.error}`);
      log("Custom preview: GP-BAL01-03 and GP-BAL01-18 recalculated.");
      const changed = await runExchange("GP-BAL01-17", "GP-BAL01-03 to 17");
      if (changed.error) throw new Error(`Choose two readings changed exchange failed: ${changed.error}`);
      log("Custom preview: GP-BAL01-03 and GP-BAL01-17 recalculated.");

      await clickTarget(state.page, canonical, config.timeouts.action, "Use canonical example");
      const restored = await waitFor(
        state.page,
        async () => {
          const observed = await readComparison();
          if (observed.alert) return { ...observed, error: observed.alert };
          if (!observed.caption.includes("GP-BAL01-03 ↔ GP-BAL01-20")) return null;
          if (!observed.feedback.includes("Canonical example restored.")) return null;
          return observed;
        },
        30000,
        "Use canonical example to restore GP-BAL01-03 to GP-BAL01-20",
      );
      if (restored.error) throw new Error(`Use canonical example failed: ${restored.error}`);
      return { control, changed, restored };
    },

    async runGuidedSetup(state) {
      const { config, log } = state;
      const admin = await openAdminFrame(state.page, config, log);

      const readOptions = async (id) =>
        admin.locator(`${id} option`).evaluateAll((options) => options.map((option) => ({ value: option.value, label: (option.textContent || "").trim() })));

      let choices = (await readOptions("#project")).filter((option) => option.value);
      if (choices.length === 0) {
        await waitFor(state.page, async () => {
          choices = (await readOptions("#project")).filter((option) => option.value);
          return choices.length > 0;
        }, config.timeouts.action, "software space choices to load");
      }
      let chosen;
      if (config.project) {
        const needle = config.project.toLowerCase();
        chosen = choices.find((option) => option.label.toLowerCase().includes(needle) || option.value.toLowerCase() === needle);
        if (!chosen) throw new Error(`REHEARSAL_PROJECT "${config.project}" did not match a software space. Choices: ${choices.map((option) => option.label).join("; ")}`);
      } else if (choices.length === 1) {
        chosen = choices[0];
      } else {
        throw new Error(`Set REHEARSAL_PROJECT to choose the software space. Choices: ${choices.map((option) => option.label).join("; ")}`);
      }
      await q(admin, selectors.admin.projectSelect).selectOption({ label: chosen.label });

      let issueTypes = [];
      await waitFor(state.page, async () => {
        issueTypes = (await readOptions("#issue-type")).filter((option) => option.value);
        return issueTypes.length > 0;
      }, config.timeouts.action, "work-item type choices to load");
      if (config.issueType) {
        const needle = config.issueType.toLowerCase();
        const match = issueTypes.find((option) => option.label.toLowerCase().includes(needle));
        if (!match) throw new Error(`REHEARSAL_ISSUE_TYPE "${config.issueType}" did not match. Choices: ${issueTypes.map((option) => option.label).join("; ")}`);
        await q(admin, selectors.admin.issueTypeSelect).selectOption({ label: match.label });
      }
      await q(admin, { css: "#advanced-settings" }).evaluate((details) => { details.open = true; });
      await q(admin, selectors.admin.policySelect).selectOption("step");
      await q(admin, selectors.admin.writeBackSelect).selectOption("system");
      await q(admin, selectors.admin.releaseStatusInput).fill(config.releaseStatus);

      const chosenSettings = {
        project: await q(admin, selectors.admin.projectSelect).evaluate((select) => select.options[select.selectedIndex]?.textContent?.trim() ?? ""),
        issueType: await q(admin, selectors.admin.issueTypeSelect).evaluate((select) => select.options[select.selectedIndex]?.textContent?.trim() ?? ""),
        linkType: await q(admin, selectors.admin.linkTypeSelect).evaluate((select) => select.options[select.selectedIndex]?.textContent?.trim() ?? ""),
        policy: await q(admin, selectors.admin.policySelect).evaluate((select) => select.options[select.selectedIndex]?.textContent?.trim() ?? ""),
        writeBack: await q(admin, selectors.admin.writeBackSelect).evaluate((select) => select.options[select.selectedIndex]?.textContent?.trim() ?? ""),
        releaseStatus: await q(admin, selectors.admin.releaseStatusInput).inputValue(),
      };

      const checkButton = await findInFrame(state.page, admin, selectors.admin.checkWorkflowButton, config.timeouts.action, "Check release workflow button");
      await clickTarget(state.page, checkButton, config.timeouts.action, "Check release workflow");
      const workflowCheck = await waitFor(
        state.page,
        async () => {
          const problem = await admin.locator(selectors.admin.problem.css).evaluate((el) => (el.hidden ? "" : el.innerText.replace(/\s+/g, " ").trim())).catch(() => "");
          if (problem) return { ok: false, message: problem };
          const statusText = compact(await admin.locator(selectors.admin.statusLine.css).innerText().catch(() => ""));
          if (statusText && !/^Checking the release workflow/i.test(statusText)) return { ok: true, message: statusText };
          return null;
        },
        config.timeouts.action * 3,
        "the release workflow check result",
      ).catch(async () => {
        const problem = await admin.locator(selectors.admin.problem.css).evaluate((el) => (el.hidden ? "" : el.innerText.replace(/\s+/g, " ").trim())).catch(() => "");
        return { ok: !problem, message: problem || compact(await admin.locator(selectors.admin.statusLine.css).innerText().catch(() => "")) };
      });

      const prepare = await findInFrame(state.page, admin, selectors.admin.prepareButton, config.timeouts.action, "Run guided setup button");
      await clickTarget(state.page, prepare, config.timeouts.action, "Run guided setup");
      const rail = await waitFor(
        state.page,
        async () => {
          const states = lib.parseSetupRail(await admin.locator(selectors.admin.setupRailStates.css).allInnerTexts().catch(() => []));
          const problem = await admin.locator(selectors.admin.problem.css).evaluate((el) => (el.hidden ? "" : el.innerText.replace(/\s+/g, " ").trim())).catch(() => "");
          const statusText = compact(await admin.locator(selectors.admin.statusLine.css).innerText().catch(() => ""));
          if (states.length === 4 && states.every((value) => value === "Done")) return { done: true, stopped: false, states, status: statusText, problem };
          if (states.some((value) => /^Stopped/.test(value))) return { done: true, stopped: true, states, status: statusText, problem };
          if (problem && states.every((value) => value !== "Not started")) return { done: true, stopped: true, states, status: statusText, problem };
          return null;
        },
        config.timeouts.prepare,
        "Run guided setup to finish its four steps",
        500,
      );
      const focusAfterReady = await admin.evaluate(() => document.activeElement?.id ?? "").catch(() => "");
      return { chosenSettings, workflowCheck, rail, focusAfterReady };
    },

    async runSelfTest(state) {
      const { config, log } = state;
      const admin = await openAdminFrame(state.page, config, log);
      const selfTest = await findInFrame(state.page, admin, selectors.admin.selfTestButton, config.timeouts.action, "Self-test button");
      await clickTarget(state.page, selfTest, config.timeouts.action, "Self-test");
      const selfOutcome = await waitFor(
        state.page,
        async () => {
          const resultsVisible = await admin.locator(selectors.admin.selfTestResults.css).evaluate((el) => !el.hidden).catch(() => false);
          const statusText = compact(await admin.locator(selectors.admin.statusLine.css).innerText().catch(() => ""));
          const problem = await admin.locator(selectors.admin.problem.css).evaluate((el) => (el.hidden ? "" : el.innerText.replace(/\s+/g, " ").trim())).catch(() => "");
          if (problem) return { problem, statusText };
          if (resultsVisible && statusText && !/^Checking lab setup/i.test(statusText)) return { problem: "", statusText };
          return null;
        },
        config.timeouts.selfTest,
        "Self-test to finish",
        500,
      );
      const coreItems = await admin.locator(selectors.admin.selfTestItems.css).allInnerTexts().catch(() => []);
      const optionalItems = await admin.locator(selectors.admin.optionalItems.css).allInnerTexts().catch(() => []);
      const gateProtection = await admin.locator(selectors.admin.gateProtection.css).innerText().catch(() => "");
      const openFailure = await findInFrame(state.page, admin, selectors.admin.openFailedCalibration, 5000, "Open failed calibration button");
      const openFailureLabel = await openFailure.locator.innerText();
      return { statusText: selfOutcome.statusText, problem: selfOutcome.problem || "", coreItems, optionalItems, gateProtection, openFailureLabel };
    },

    async openLookBack(state) {
      const { config, log } = state;
      const admin = await openAdminFrame(state.page, config, log);
      const openFailure = await findInFrame(state.page, admin, selectors.admin.openFailedCalibration, config.timeouts.action, "Open failed calibration button");
      const followed = await clickAndFollow(state.context, state.page, openFailure.locator);
      if (followed.isNew) {
        const old = state.page;
        state.page = followed.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      state.calibrationUrl = state.page.url();
      await scrollFrameIntoView(panel);
      const now = state.now ?? (() => Date.now());
      const counts = await readLookBackPanel(panel, now);
      const evidence = await readEvidenceHash(panel);
      return { counts, evidence };
    },

    async draftNotice(state, ctx) {
      const { config, log } = state;
      let panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const reviewLink = await findInFrame(state.page, panel, selectors.panel.reviewContainmentLink, config.timeouts.action, "Review containment link");
      await reviewLink.locator.click({ timeout: config.timeouts.action }).catch(() => {});
      const draftButton = await findInFrame(state.page, panel, selectors.panel.draftNoticeQ2Button, config.timeouts.action, "Draft notice button for GP-26Q2");
      await assertEnabled(state.page, panel, draftButton, "Draft notice for GP-26Q2");
      await clickTarget(state.page, draftButton, config.timeouts.action, "Draft notice for GP-26Q2");
      const openDraft = await findInFrame(state.page, panel, selectors.panel.openDraftButton, 90000, "Open draft button after drafting Customer B's notice");
      const openDraftLabel = compact(await openDraft.locator.innerText());
      const draftFollowed = await clickAndFollow(state.context, state.page, openDraft.locator);
      const draftPage = draftFollowed.page;
      await settleAdoptedPage(draftPage, config, log);
      const draftText = await waitForPageText(draftPage, /DRAFT CUSTOMER NOTICE/i, 30000, "the draft notice text on the Jira draft work item");
      await screenshot(state, ctx, "draft", draftPage);
      if (draftFollowed.isNew) {
        await draftPage.close().catch(() => {});
      } else {
        await gotoSite(state.page, state.calibrationUrl, config, log);
      }
      panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      return { openDraftLabel, draftText };
    },

    async exerciseTestYourself(state, ctx) {
      const { config, log } = state;
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      return exerciseTestYourselfInPanel(state, panel);
    },

    async readCalibrationPanel(state) {
      const { config, log } = state;
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const now = state.now ?? (() => Date.now());
      const counts = await readLookBackPanel(panel, now);
      const evidence = await readEvidenceHash(panel);
      return { counts, evidence };
    },

    async openLotAndAttemptRelease(state, ctx, { point, shot }) {
      const { config, log } = state;
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const lotLink = await findInFrame(state.page, panel, selectors.panel.lotLink, config.timeouts.action, "GP-26Q4 button in the lots table");
      const followed = await clickAndFollow(state.context, state.page, lotLink.locator);
      if (followed.isNew) {
        const old = state.page;
        state.page = followed.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      state.lotUrl = state.page.url();
      await scrollFrameIntoView(lotPanel);
      const before = await readLotPanel(lotPanel);
      ctx.observeStatus(before.status);
      const refusal = await attemptReleaseTransition(state, ctx, { currentStatus: before.status, point, shot });
      return { before, refusal };
    },

    async attemptRelease(state, ctx, options) {
      return attemptReleaseTransition(state, ctx, options);
    },

    async approveOriginalRelease(state, ctx) {
      const { config, log } = state;
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      await scrollFrameIntoView(lotPanel);
      const before = await readLotPanel(lotPanel);
      const approveTarget = await findInFrame(state.page, lotPanel, selectors.panel.sourceApproveReleaseButton, config.timeouts.action, "Approve release under the held source calibration");
      await assertEnabled(state.page, lotPanel, approveTarget, "Approve release");
      const approveAlertBefore = await readVisibleAlerts(lotPanel);
      await clickTarget(state.page, approveTarget, config.timeouts.action, "Approve release");
      const approval = await waitFor(
        state.page,
        async () => {
          const info = await readLotPanel(lotPanel).catch(() => null);
          if (!info) return null;
          const alert = newAlertText(approveAlertBefore, await readVisibleAlerts(lotPanel));
          if (alert) return { error: alert };
          if (/Second-person approval is current|Current approval covers this source/i.test(info.allText)) return { info };
          return null;
        },
        60000,
        "second-person approval to be recorded",
      );
      if (approval.error) return { before, error: approval.error };
      const approved = await readLotPanel(lotPanel);
      return { before, approved };
    },

    async openLabForCorrection(state) {
      const { config, log } = state;
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      const openSource = await findInFrame(state.page, lotPanel, selectors.panel.openSourceCalibrationButton, config.timeouts.action, "Open source calibration button");
      const followed = await clickAndFollow(state.context, state.page, openSource.locator);
      if (followed.isNew) {
        const old = state.page;
        state.page = followed.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      let panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      state.calibrationUrl = state.page.url();
      await scrollFrameIntoView(panel);
      const editLab = await findInFrame(state.page, panel, selectors.panel.editLabButton, config.timeouts.action, "Edit lab button");
      const toLab = await clickAndFollow(state.context, state.page, editLab.locator);
      if (toLab.isNew) {
        const old = state.page;
        state.page = toLab.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      const lab = await openNotebookPanel(state.page, "lab", config, log, []);
      const headerText = await waitFor(
        state.page,
        async () => {
          const text = compact(await q(lab, selectors.lab.headerCounts).innerText().catch(() => ""));
          return lib.parseLabHeaderCounts(text).measurements !== null ? text : null;
        },
        config.timeouts.load,
        "the Lab header counts",
      ).catch(() => "");
      return { headerText };
    },

    async loadCorrectedExport(state) {
      const { config, log } = state;
      const lab = await openNotebookPanel(state.page, "lab", config, log, []);
      const csvTab = await findInFrame(state.page, lab, selectors.lab.tabs, config.timeouts.action, "CSV import tab");
      await clickTarget(state.page, csvTab, config.timeouts.action, "CSV import tab");
      const loadButton = await findInFrame(state.page, lab, selectors.lab.loadCorrectedExportButton, config.timeouts.action, "Load corrected export button");
      await clickTarget(state.page, loadButton, config.timeouts.action, "Load corrected export");
      return q(lab, selectors.lab.csvContents).inputValue();
    },

    async previewCorrectionImport(state) {
      const { config, log } = state;
      const lab = await openNotebookPanel(state.page, "lab", config, log, []);
      const previewButton = await findInFrame(state.page, lab, selectors.lab.previewImportButton, config.timeouts.action, "Preview import button");
      await clickTarget(state.page, previewButton, config.timeouts.action, "Preview import");
      return waitFor(
        state.page,
        async () => {
          const table = toLocator(lab, selectors.lab.amendmentTable);
          if ((await table.count().catch(() => 0)) === 0) return null;
          const bodyRows = await table.first().locator("tbody tr").evaluateAll((trs) =>
            trs.map((tr) => Array.from(tr.querySelectorAll("th, td")).map((cell) => (cell.innerText || "").trim())),
          );
          if (bodyRows.length < 5) return null;
          const heading = compact(await q(lab, selectors.lab.importPreviewHeading).innerText().catch(() => ""));
          return { heading, bodyRows };
        },
        60000,
        "the import preview comparison table",
      );
    },

    async importCorrection(state) {
      const { config, log } = state;
      const lab = await openNotebookPanel(state.page, "lab", config, log, []);
      const importButton = await findInFrame(state.page, lab, selectors.lab.importButton, 10000, "Import 2 measurements button");
      const importLabel = compact(await importButton.locator.innerText());
      if (!/^Import 2 measurements$/i.test(importLabel)) throw new Error(`Expected the import button to read "Import 2 measurements" but it read "${importLabel}".`);
      const importAlertBefore = await readVisibleAlerts(lab);
      await clickTarget(state.page, importButton, config.timeouts.action, "Import 2 measurements");
      const saved = await waitFor(
        state.page,
        async () => {
          const alert = newAlertText(importAlertBefore, await readVisibleAlerts(lab));
          if (alert) return { error: alert };
          const statusText = compact(await q(lab, selectors.lab.statusLine).innerText().catch(() => ""));
          if (/^Saved\./.test(statusText) || /current lab contains the imported readings/i.test(statusText)) return { status: statusText };
          return null;
        },
        90000,
        "the corrected measurements to save",
      );
      return { importLabel, saved };
    },

    async returnToCorrectedLookBack(state) {
      const { config, log } = state;
      const lab = await openNotebookPanel(state.page, "lab", config, log, []);
      const returnButton = await findInFrame(state.page, lab, selectors.lab.returnToFailedCalibration, 15000, "Return to failed calibration button");
      const back = await clickAndFollow(state.context, state.page, returnButton.locator);
      if (back.isNew) {
        const old = state.page;
        state.page = back.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      state.calibrationUrl = state.page.url();
      await scrollFrameIntoView(panel);
      const now = state.now ?? (() => Date.now());
      const after = await readLookBackPanel(panel, now);
      const afterHash = (await readEvidenceHash(panel)).hash;
      return { after, afterHash };
    },

    async openCalibrationFromLot(state) {
      const { config, log } = state;
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      const openSource = await findInFrame(state.page, lotPanel, selectors.panel.openSourceCalibrationButton, config.timeouts.action, "Open source calibration button");
      const back = await clickAndFollow(state.context, state.page, openSource.locator);
      if (back.isNew) {
        const old = state.page;
        state.page = back.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      state.calibrationUrl = state.page.url();
      await scrollFrameIntoView(panel);
      return panel;
    },

    async inspectWithdrawalTarget(state) {
      const { config, log } = state;
      let panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const obsoleteLocator = await findScopedButton(
        state.page,
        toLocator(panel, selectors.panel.lotsQ2Row),
        selectors.panel.openObsoleteDraftButton.name,
        config.timeouts.action,
        "Open obsolete draft button",
      );
      const obsoleteLabel = compact(await obsoleteLocator.innerText());
      const obsoleteKey = obsoleteLabel.split(/\s+/).pop();
      const obsoleteFollowed = await clickAndFollow(state.context, state.page, obsoleteLocator);
      const draftPage = obsoleteFollowed.page;
      await settleAdoptedPage(draftPage, config, log);
      const draftText = await waitForPageText(draftPage, /DRAFT CUSTOMER NOTICE/i, 30000, "the obsolete draft text");
      if (obsoleteFollowed.isNew) {
        await draftPage.close().catch(() => {});
      } else {
        await gotoSite(state.page, state.calibrationUrl, config, log);
      }
      panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const withdrawLocator = await findScopedButton(
        state.page,
        toLocator(panel, selectors.panel.lotsQ2Row),
        selectors.panel.withdrawDraftButton.name,
        config.timeouts.action,
        "Withdraw draft button",
      );
      const withdrawLabel = compact(await withdrawLocator.innerText());
      const withdrawKey = withdrawLabel.split(/\s+/).pop();
      return { obsoleteLabel, obsoleteKey, draftText, withdrawLabel, withdrawKey };
    },

    async withdrawDraft(state, ctx, expectedKey) {
      const { config, log } = state;
      let panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const withdrawLocator = await findScopedButton(
        state.page,
        toLocator(panel, selectors.panel.lotsQ2Row),
        selectors.panel.withdrawDraftButton.name,
        config.timeouts.action,
        "Withdraw draft button",
      );
      const withdrawLabel = compact(await withdrawLocator.innerText());
      const withdrawKey = withdrawLabel.split(/\s+/).pop();
      if (!expectedKey || withdrawKey !== expectedKey) {
        throw new Error(`Refusing to click Withdraw draft: expected step 5 draft ${expectedKey ?? "(none)"} but the GP-26Q2 row shows "${withdrawLabel}".`);
      }
      await assertEnabled(state.page, panel, { locator: withdrawLocator }, "Withdraw draft");
      await clickTarget(state.page, { locator: withdrawLocator }, config.timeouts.action, "Withdraw draft");
      const withdrawnLocator = await findScopedButton(
        state.page,
        toLocator(panel, selectors.panel.lotsQ2Row),
        selectors.panel.openWithdrawnDraftButton.name,
        60000,
        "Open withdrawn draft button after withdrawing",
      );
      const withdrawnLabel = compact(await withdrawnLocator.innerText());
      const withdrawnKey = withdrawnLabel.split(/\s+/).pop();
      const withdrawnFollowed = await clickAndFollow(state.context, state.page, withdrawnLocator);
      const withdrawnPage = withdrawnFollowed.page;
      await settleAdoptedPage(withdrawnPage, config, log);
      const afterWithdrawText = await waitForPageText(withdrawnPage, /DRAFT CUSTOMER NOTICE/i, 30000, "the withdrawn draft text");
      await screenshot(state, ctx, "withdrawn-draft", withdrawnPage);
      if (withdrawnFollowed.isNew) {
        await withdrawnPage.close().catch(() => {});
      } else {
        await gotoSite(state.page, state.calibrationUrl, config, log);
      }
      await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      return { withdrawLabel, withdrawKey, withdrawnLabel, withdrawnKey, afterWithdrawText };
    },

    async readImpactRecord(state, ctx) {
      const { config, log } = state;
      let panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const impactLink = await findInFrame(state.page, panel, selectors.panel.impactRecordLink, config.timeouts.action, "Impact record link");
      await impactLink.locator.click({ timeout: config.timeouts.action }).catch(() => {});
      const impactAlertBefore = await readVisibleAlerts(panel);
      const impactDocument = toLocator(panel, selectors.panel.impactDocument);
      if ((await impactDocument.count().catch(() => 0)) === 0) {
        const showRecord = await findInFrame(state.page, panel, selectors.panel.impactShowRecordSummary, config.timeouts.action, "Show the record summary");
        await clickTarget(state.page, showRecord, config.timeouts.action, "Show the record");
      }
      const recordText = await waitFor(
        state.page,
        async () => {
          const text = await q(panel, selectors.panel.impactDocument).innerText().catch(() => "");
          if (/Withdrawn customer drafts/i.test(text) && /Superseding look-back hash/i.test(text) && !/Computing the record evidence hash/i.test(text)) return text;
          const alerts = newAlertText(impactAlertBefore, await readVisibleAlerts(panel));
          if (alerts) return { error: alerts };
          return null;
        },
        60000,
        "the Impact assessment record to build",
      );
      if (recordText?.error) throw new Error(`Impact record failed: ${recordText.error}`);
      await screenshot(state, ctx, "impact-record");
      return recordText;
    },

    async readCurrentLotPanel(state) {
      const { config, log } = state;
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      await scrollFrameIntoView(lotPanel);
      return readLotPanel(lotPanel);
    },

    async repairHold(state, ctx) {
      const { config, log } = state;
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      await scrollFrameIntoView(lotPanel);
      const repairTarget = await findInFrame(state.page, lotPanel, selectors.panel.sourceRepairHoldButton, config.timeouts.action, "Repair hold under the source calibration");
      await assertEnabled(state.page, lotPanel, repairTarget, "Repair hold");
      const repairAlertBefore = await readVisibleAlerts(lotPanel);
      await clickTarget(state.page, repairTarget, config.timeouts.action, "Repair hold");
      const repaired = await waitFor(
        state.page,
        async () => {
          const info = await readLotPanel(lotPanel).catch(() => null);
          if (!info) return null;
          const alert = newAlertText(repairAlertBefore, await readVisibleAlerts(lotPanel));
          if (alert) return { error: alert };
          if (/needs approval from a different person|awaiting second-person approval|A different person needs to approve/i.test(info.allText)) return { info };
          const stillRepair = await q(lotPanel, selectors.panel.sourceRepairHoldButton).isVisible().catch(() => false);
          if (!stillRepair && /Approve release/i.test(info.allText)) return { info };
          return null;
        },
        60000,
        "Repair hold to finish",
      );
      if (repaired.error) return { error: `Repair hold failed: ${repaired.error}` };
      return { ok: true };
    },

    async renewApproval(state, ctx) {
      const { config, log } = state;
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      await scrollFrameIntoView(lotPanel);
      const approveTarget = await findInFrame(state.page, lotPanel, selectors.panel.sourceApproveReleaseButton, config.timeouts.action, "Approve release under the source calibration after repair");
      await assertEnabled(state.page, lotPanel, approveTarget, "Approve release");
      const renewAlertBefore = await readVisibleAlerts(lotPanel);
      await clickTarget(state.page, approveTarget, config.timeouts.action, "Approve release");
      const approved = await waitFor(
        state.page,
        async () => {
          const info = await readLotPanel(lotPanel).catch(() => null);
          if (!info) return null;
          const alert = newAlertText(renewAlertBefore, await readVisibleAlerts(lotPanel));
          if (alert) return { error: alert };
          if (/Second-person approval is current|Current approval covers this source/i.test(info.allText)) return { info };
          return null;
        },
        60000,
        "the renewed second-person approval to be recorded",
      );
      if (approved.error) return { error: `Approve release failed: ${approved.error}` };
      const renewed = await readLotPanel(lotPanel);
      return { renewed };
    },

    async openSourceAfterRelease(state) {
      const { config, log } = state;
      const lotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      await scrollFrameIntoView(lotPanel);
      const openSource = await findInFrame(state.page, lotPanel, selectors.panel.openSourceCalibrationButton, config.timeouts.action, "Open source calibration button after release");
      const followed = await clickAndFollow(state.context, state.page, openSource.locator);
      if (followed.isNew) {
        const old = state.page;
        state.page = followed.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      state.calibrationUrl = state.page.url();
      await scrollFrameIntoView(panel);
      return panel;
    },

    async listOnsetCandidates(state) {
      const { config, log } = state;
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const items = toLocator(panel, selectors.panel.onsetCandidateItems);
      await waitFor(state.page, async () => (await items.count()) > 0, 30000, "Linked onset candidates to list");
      return items.evaluateAll((nodes) =>
        nodes.map((li, index) => ({
          index,
          text: (li.innerText || "").replace(/\s+/g, " ").trim(),
          datetime: li.querySelector("time")?.getAttribute("datetime") ?? null,
          openLabel: li.querySelector("button[aria-label^='Open context ']")?.getAttribute("aria-label") ?? null,
        })),
      );
    },

    async clickOnsetMarker(state, ctx, candidate) {
      const { config, log } = state;
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const marker = toLocator(panel, selectors.panel.onsetMarkers).nth(candidate.index);
      const markerLabel = await marker.getAttribute("aria-label").catch(() => null);
      await marker.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
      await clickTarget(state.page, { locator: marker }, config.timeouts.action, `the 14 July onset marker (${markerLabel ?? candidate.index})`);
      const previewAlertBefore = await readVisibleAlerts(panel);
      const preview = await waitFor(
        state.page,
        async () => {
          const alert = newAlertText(previewAlertBefore, await readVisibleAlerts(panel));
          if (alert) return { error: alert };
          const labelText = await q(panel, selectors.panel.onsetPreviewLabel).innerText().catch(() => "");
          const label = lib.parsePreviewLabel(labelText);
          if (!label) return null;
          const summaryText = await q(panel, selectors.panel.previewSummary).innerText().catch(() => "");
          if (!/still conforms/i.test(summaryText)) return null;
          const counts = lib.parsePreviewCounts(summaryText);
          if (counts.stillConforms === undefined) return null;
          const hashText = await q(panel, selectors.panel.previewHash).innerText().catch(() => "");
          return { labelText, summaryText, hashText, markerLabel };
        },
        60000,
        "the 14 July preview (Requiring review 16 to 11)",
      );
      return preview;
    },

    async clearPreview(state, ctx) {
      const { config, log } = state;
      const panel = await openNotebookPanel(state.page, "calibration", config, log, selectors.jira.revealCalibrationPanel);
      await scrollFrameIntoView(panel);
      const clearTarget = await findInFrame(state.page, panel, selectors.panel.clearPreviewButton, config.timeouts.action, "Clear preview button");
      await clickTarget(state.page, clearTarget, config.timeouts.action, "Clear preview");
      await waitFor(state.page, async () => (await toLocator(panel, selectors.panel.previewSummary).count().catch(() => 0)) === 0, 20000, "Clear preview to remove the preview");
      const now = state.now ?? (() => Date.now());
      const afterClear = await readLookBackPanel(panel, now);
      const savedHash = (await readEvidenceHash(panel)).hash;
      const withdrawnVisible = await q(panel, selectors.panel.openWithdrawnDraftButton).isVisible().catch(() => false);
      const withdrawnLabel = withdrawnVisible ? compact(await q(panel, selectors.panel.openWithdrawnDraftButton).innerText().catch(() => "")) : null;
      const lotLink = await findInFrame(state.page, panel, selectors.panel.lotLink, config.timeouts.action, "GP-26Q4 button in the lots table");
      const followed = await clickAndFollow(state.context, state.page, lotLink.locator);
      if (followed.isNew) {
        const old = state.page;
        state.page = followed.page;
        await old.close().catch(() => {});
      }
      await settleAdoptedPage(state.page, config, log);
      const finalLotPanel = await openNotebookPanel(state.page, "lot", config, log, selectors.jira.revealLotContext);
      const finalLot = await readLotPanel(finalLotPanel);
      await screenshot(state, ctx, "after-clear-lot-status");
      return { afterClear, savedHash, withdrawnVisible, withdrawnLabel, finalLot };
    },
  };
}

async function exerciseTestYourselfInPanel(state, panel) {
  const { config, log } = state;
  try {
    const details = panel.locator(selectors.panel.challengeDetails.css).first();
    if ((await details.count().catch(() => 0)) === 0) return { exercised: false, reason: "Test yourself disclosure not found" };
    const isOpen = await details.evaluate((el) => el.open).catch(() => false);
    if (!isOpen) await details.locator("summary").first().click({ timeout: config.timeouts.action });
    const cards = details.locator("article.challenge-card");
    const cardCount = await cards.count();
    const answers = [];
    for (let index = 0; index < cardCount; index++) {
      const card = cards.nth(index);
      const name = (await card.getAttribute("data-challenge")) ?? `card-${index + 1}`;
      const inputs = card.locator("input[type='checkbox'], input[type='radio']");
      const inputCount = await inputs.count();
      let anyChecked = false;
      for (let input = 0; input < inputCount; input++) {
        if (await inputs.nth(input).isChecked().catch(() => false)) anyChecked = true;
      }
      if (!anyChecked && inputCount > 0) await inputs.first().check({ timeout: config.timeouts.action });
      const reveal = card.getByRole("button", { name: /^Reveal answer:/ }).first();
      await reveal.click({ timeout: config.timeouts.action });
      const answer = await waitFor(
        state.page,
        async () => {
          const text = compact(await card.locator(".challenge-answer").first().innerText().catch(() => ""));
          return text || null;
        },
        config.timeouts.action * 2,
        `${name} engine answer`,
      );
      answers.push({ card: name, answer });
    }
    const reset = details.getByRole("button", { name: "Reset challenge", exact: true }).first();
    await reset.click({ timeout: config.timeouts.action });
    await waitFor(state.page, async () => (await details.locator(".challenge-answer").count().catch(() => 0)) === 0, config.timeouts.action, "Reset challenge to clear the answers");
    return { exercised: true, answers };
  } catch (error) {
    log(`Test yourself optional check did not finish: ${compact(error.message)}`);
    return { exercised: false, reason: compact(error.message) };
  }
}

// ---------------------------------------------------------------------------
// Steps

export async function step1OpenConfigure(state, ctx) {
  const { ui } = state;
  state.timing.linkOpenedAt = state.now();
  const observed = await ui.openConfigure(state);
  ctx.addCheck("configure_open", {
    expected: "The Configure page headed Lab settings is open and ready, with no problem reported",
    observed,
    pass: observed.heading === "Lab settings" && observed.problemHidden && observed.fieldsEnabled,
  });
  await ui.screenshot(state, ctx, "configure-open");
}

export async function step2Preview(state, ctx) {
  const { config, ui } = state;
  const investigation = await ui.previewInvestigation(state);
  const investigationCheck = lib.checkInvestigationPreview(investigation);
  ctx.addCheck("preview_investigation", { ...investigationCheck, required: true });
  ctx.note(`Preview the investigation: ${compact(investigation.figures, 200)}`);
  await ui.screenshot(state, ctx, "preview-investigation");

  const correctionRaw = await ui.previewCorrection(state);
  const correction = { ...correctionRaw, summary: compactItems(correctionRaw.summary) };
  const correctionCheck = lib.checkCorrectionPreviewPanel(correction);
  ctx.addCheck("preview_correction", { ...correctionCheck, required: true });
  ctx.note(`Preview the correction: ${compact(correction.summary.join(" "), 300)}`);
  await ui.screenshot(state, ctx, "preview-correction");

  if (config.customPreview) {
    const customRaw = await ui.exerciseCustomPreview(state);
    const normalize = (entry) => (entry ? { ...entry, summary: compactItems(entry.summary) } : entry);
    const custom = { control: normalize(customRaw.control), changed: normalize(customRaw.changed), restored: normalize(customRaw.restored) };
    const customCheck = lib.checkCustomCorrectionPreview(custom);
    ctx.addCheck("custom_correction_preview", { ...customCheck, required: true });
    ctx.note(`Custom correction preview: ${compact(custom.control.caption, 160)}; ${compact(custom.changed.caption, 160)}; ${compact(custom.restored.feedback, 120)}`);
    await ui.screenshot(state, ctx, "preview-custom-correction");
  } else {
    ctx.note("Custom correction preview skipped: set REHEARSAL_CUSTOM_PREVIEW=1 on a build with Choose two readings to exercise it.");
  }
}

export async function step3GuidedSetup(state, ctx) {
  const { ui } = state;
  const setup = await ui.runGuidedSetup(state);
  ctx.note(`Configure choices: ${JSON.stringify(setup.chosenSettings)}`);
  ctx.note(`Check release workflow: ${setup.workflowCheck.message}`);
  await ui.screenshot(state, ctx, "configure-ready");
  if (setup.rail.stopped) {
    throw new Error(`Run guided setup stopped: ${setup.rail.problem || setup.rail.status || "see the setup step list"} (steps: ${setup.rail.states.join(", ")})`);
  }
  ctx.addCheck("setup_rail", {
    expected: "Four setup steps Done and status 'Guided setup ready'; focus moves to Open failed calibration",
    observed: { railStates: setup.rail.states, status: setup.rail.status, focusAfterReady: setup.focusAfterReady, workflowCheck: setup.workflowCheck.message },
    pass: setup.rail.states.length === 4 && setup.rail.states.every((value) => value === "Done") && /Guided setup ready/i.test(setup.rail.status),
  });

  const self = await ui.runSelfTest(state);
  const coreItems = compactItems(self.coreItems);
  const optionalItems = compactItems(self.optionalItems);
  const gateProtection = compact(self.gateProtection ?? "");
  const reference = lib.parseReferenceRows(coreItems.join("\n"));
  const workflowLine = optionalItems.find((item) => /^Workflow protection/i.test(item)) ?? gateProtection;
  const workflowOk = /Workflow protection verified/i.test(workflowLine) || /Workflow protection:\s*ready/i.test(workflowLine);
  ctx.counts = { referenceRows: reference };
  ctx.addCheck("self_test", {
    expected: "Self-test reports 71 of 71 reference rows match and 'Investigation ready. Core setup self-test passed.' (sample ready)",
    observed: { status: self.statusText, problem: self.problem || null, reference, coreChecks: coreItems.map((item) => compact(item, 160)) },
    pass: lib.selfTestPassed({ statusText: self.statusText, reference, problem: self.problem }),
  });
  ctx.addCheck("workflow_protection", {
    expected: "Self-test reports Workflow protection verified from the recorded refusal",
    observed: { workflowLine: compact(workflowLine, 400), gateProtection: compact(gateProtection, 400) },
    pass: workflowOk,
  });
  await ui.screenshot(state, ctx, "configure");
  const openLabel = compact(self.openFailureLabel ?? "");
  state.calibrationKey = openLabel.replace(/^Open failed calibration\s+/i, "").trim();
  ctx.note(`Failed calibration button: ${openLabel}`);
}

export async function step4OpenLookBack(state, ctx) {
  const { log, ui } = state;
  const { counts, evidence } = await ui.openLookBack(state);
  ctx.counts = {
    measurements: counts.measurements,
    verdicts: counts.verdicts,
    inScope: counts.inScope,
    requireReview: counts.consequence.requireReview,
    shippedCustomers: counts.consequence.shippedLetters,
    unshipped: counts.consequence.unshipped,
  };
  ctx.evidenceHash = evidence.hash;
  const stored = Array.isArray(evidence.stored) ? evidence.stored : [];
  ctx.note(`Stored evidence runs: ${stored.join(" | ") || "none shown"}`);
  for (const check of lib.checkBaselinePanel({
    verdicts: counts.verdicts,
    consequence: counts.consequence,
    lots: counts.lots,
    evidenceHash: evidence.hash,
    measurements: counts.measurements,
  })) {
    ctx.addCheck(check.id, { ...check, required: true });
  }
  if (state.timing.firstVerdictAt === null && lib.hasVerdictCounts(counts.verdicts) && Number.isFinite(counts.verdictObservedAt)) {
    state.timing.firstVerdictAt = counts.verdictObservedAt;
    const marks = lib.timingMarks(state.timing);
    ctx.note(`Timing mark link to verdict: ${lib.formatMilliseconds(marks.linkToVerdictMs)}`);
    log(`Timing mark: link to verdict ${lib.formatMilliseconds(marks.linkToVerdictMs)}.`);
  }
  await ui.screenshot(state, ctx, "lookback");
}

export async function step5DraftNotice(state, ctx) {
  const { ui } = state;
  const draft = await ui.draftNotice(state, ctx);
  const openDraftLabel = compact(draft.openDraftLabel);
  const draftKey = openDraftLabel.split(/\s+/).pop();
  state.draftKey = draftKey;
  const flatDraft = String(draft.draftText ?? "").replace(/\s+/g, " ");
  const draftObserved = {
    draftKey,
    openDraftLabel,
    hasDraftNotice: /DRAFT CUSTOMER NOTICE/i.test(flatDraft),
    hasProtectedLine: /held in protected Forge SQL/i.test(flatDraft),
    namesLot: /GP-26Q2/.test(flatDraft),
    leaksCustomer: /Fictional Customer B/i.test(flatDraft),
  };
  ctx.addCheck("draft_notice", {
    expected: "Draft names lot GP-26Q2 and says the customer name is held in protected Forge SQL; it does not name Customer B; left unsent",
    observed: draftObserved,
    pass: draftObserved.hasDraftNotice && draftObserved.hasProtectedLine && draftObserved.namesLot && !draftObserved.leaksCustomer,
  });
  const challenge = await ui.exerciseTestYourself(state, ctx);
  ctx.addCheck("test_yourself_optional", {
    expected: "Open Test yourself, reveal the three engine answers, then Reset challenge; nothing is saved",
    observed: challenge,
    pass: challenge.exercised === true,
    required: false,
  });
}

export async function step6FirstRefusal(state, ctx) {
  const { config, log, ui } = state;
  const start = await ui.readCalibrationPanel(state);
  const startCounts = start.counts;
  ctx.evidenceHash = start.evidence.hash;
  ctx.counts = {
    measurements: startCounts.measurements,
    verdicts: startCounts.verdicts,
    inScope: startCounts.inScope,
    requireReview: startCounts.consequence.requireReview,
    shippedCustomers: startCounts.consequence.shippedLetters,
    unshipped: startCounts.consequence.unshipped,
  };
  const { before, refusal } = await ui.openLotAndAttemptRelease(state, ctx, {
    point: "first release attempt (before approval)",
    shot: "refusal-initial",
  });
  ctx.observeStatus(before.status);
  const heldByTechnician = before.allText.includes("Held by the fictional sample technician.");
  const readingMatch = before.sourceTexts.join("\n").match(/(\d+)\s+readings? require review/i);
  if (readingMatch) ctx.counts = { ...(ctx.counts ?? {}), lotReadings: Number(readingMatch[1]) };

  const afterStatus = refusal.statusAfter;
  ctx.observeStatus(afterStatus);
  ctx.addCheck("initial_release_refused", {
    expected: `Validator refusal alone with Jira status unchanged (still "${before.status}", not "${config.releaseStatus}"); the lot panel shows the fictional technician hold`,
    observed: {
      heldByTechnician,
      outcome: refusal.outcome,
      classification: refusal.classification,
      message: refusal.message,
      signals: refusal.signals,
      statusBefore: before.status,
      statusAfter: afterStatus,
      dialogSeen: refusal.dialogSeen,
    },
    pass: lib.refusalCheckPasses(refusal, before.status, afterStatus, config.releaseStatus) && heldByTechnician,
  });
  ctx.addCheck("first_refusal_status_unchanged", {
    expected: `Jira status still "${before.status}" (not "${config.releaseStatus}") after the first refusal`,
    observed: { statusBefore: before.status, statusAfter: afterStatus, releaseStatus: config.releaseStatus },
    pass: lib.statusUnchanged(before.status, afterStatus, config.releaseStatus),
  });
  if (refusal.message) recordRefusal(ctx, refusal);
  const refusalPassed = lib.refusalCheckPasses(refusal, before.status, afterStatus, config.releaseStatus);
  if (state.timing.firstRefusalAt === null && refusalPassed && Number.isFinite(refusal.observedAt)) {
    state.timing.firstRefusalAt = refusal.observedAt;
    const marks = lib.timingMarks(state.timing);
    ctx.note(`Timing mark link to first refusal: ${lib.formatMilliseconds(marks.linkToFirstRefusalMs)}`);
    log(`Timing mark: link to first refusal ${lib.formatMilliseconds(marks.linkToFirstRefusalMs)}.`);
  }
  await ui.screenshot(state, ctx, "first-refusal");
}

export async function step7ApproveOriginal(state, ctx) {
  const { config, ui } = state;
  const { before, approved, error } = await ui.approveOriginalRelease(state, ctx);
  ctx.observeStatus(before.status);
  if (error) throw new Error(`Approve release failed: ${error}`);
  ctx.observeStatus(approved.status);
  const approvalLine = approved.headerText.split(/\r?\n/).map((line) => compact(line)).find((line) => /approval/i.test(line)) ?? "";
  const approvalOk =
    /Second-person approval is current|Current approval covers this source/i.test(approved.allText) &&
    lib.statusUnchanged(before.status, approved.status, config.releaseStatus);
  ctx.addCheck("original_approval", {
    expected: "Second-person approval recorded under the held source calibration; lot left unreleased with Jira status unchanged",
    observed: { approvalLine, statusBefore: before.status, status: approved.status, fixtureHolderLine: compact(approved.headerText).slice(0, 400) },
    pass: approvalOk,
  });
  await ui.screenshot(state, ctx, "approved");
}

export async function step8ImportCorrection(state, ctx) {
  const { ui } = state;
  const lab = await ui.openLabForCorrection(state);
  const headerText = compact(lab.headerText ?? "");
  const labCounts = lib.parseLabHeaderCounts(headerText);
  state.measurements = labCounts.measurements;
  ctx.note(`Lab header: ${headerText}`);
  ctx.addCheck("baseline_measurements", {
    expected: "The Lab header reports 71 measurements before the correction",
    observed: { headerText, measurements: labCounts.measurements },
    pass: labCounts.measurements === 71,
  });

  const csvText = await ui.loadCorrectedExport(state);
  const csvLoaded = lib.CORRECTION_CSV_ROWS.every(([id, value]) => csvText.includes(id) && csvText.includes(value));
  ctx.addCheck("correction_csv_loaded", {
    expected: "Load corrected export fills CSV contents with GP-BAL01-03 = 100015 and GP-BAL01-20 = 100034",
    observed: { csvLoaded, csvRows: lib.CORRECTION_CSV_ROWS },
    pass: csvLoaded,
  });

  const preview = await ui.previewCorrectionImport(state);
  const previewTable = {};
  for (const row of preview.bodyRows) {
    if (row.length >= 3) previewTable[row[0]] = { saved: row[1], proposed: row[2] };
  }
  const previewCheck = lib.checkCorrectionPreview(previewTable);
  ctx.addCheck("correction_preview", { ...previewCheck, required: true });
  ctx.note(`Preview heading: ${preview.heading}`);
  ctx.counts = {
    measurements: labCounts.measurements,
    verdicts: {
      stillConforms: Number(previewTable["Still conforms"]?.proposed),
      nowFails: Number(previewTable["Now fails"]?.proposed),
      indeterminate: Number(previewTable["Indeterminate"]?.proposed),
    },
    requireReview: Number(previewTable["Measurements needing review"]?.proposed),
    shippedCustomers: lib.customerLetters(previewTable["Shipped customers needing review"]?.proposed),
    unshipped: [{ lot: "GP-26Q4", results: Number(previewTable["GP-26Q4 flagged (unshipped)"]?.proposed) }],
  };
  await ui.screenshot(state, ctx, "preview");

  const imported = await ui.importCorrection(state);
  const saved = imported.saved ?? {};
  if (saved.error) throw new Error(`Import failed: ${saved.error}`);
  ctx.note(`Import button: ${imported.importLabel}; status: ${saved.status}`);

  const corrected = await ui.returnToCorrectedLookBack(state);
  const after = corrected.after;
  const afterHash = corrected.afterHash;
  ctx.counts = {
    measurements: labCounts.measurements,
    verdicts: after.verdicts,
    inScope: after.inScope,
    requireReview: after.consequence.requireReview,
    shippedCustomers: after.consequence.shippedLetters,
    unshipped: after.consequence.unshipped,
  };
  ctx.evidenceHash = afterHash;
  for (const check of lib.checkCorrectedPanel({ verdicts: after.verdicts, consequence: after.consequence, lots: after.lots, evidenceHash: afterHash })) {
    ctx.addCheck(check.id, { ...check, required: true });
  }
  await ui.screenshot(state, ctx, "corrected-lookback");
}

export async function step9StaleRefusalWithdraw(state, ctx) {
  const { config, ui } = state;
  const start = await ui.readCalibrationPanel(state);
  const countsNow = start.counts;
  const hashNow = start.evidence.hash;
  ctx.counts = {
    measurements: countsNow.measurements,
    verdicts: countsNow.verdicts,
    inScope: countsNow.inScope,
    requireReview: countsNow.consequence.requireReview,
    shippedCustomers: countsNow.consequence.shippedLetters,
    unshipped: countsNow.consequence.unshipped,
  };
  ctx.evidenceHash = hashNow;

  const stale = await ui.openLotAndAttemptRelease(state, ctx, {
    point: "release attempt on the stale approval",
    shot: "refusal-stale",
  });
  const before = stale.before;
  const refusal = stale.refusal;
  ctx.observeStatus(before.status);
  const staleShown = /older evidence|needs repair|Repair hold/i.test(before.allText);
  const afterStatus = refusal.statusAfter;
  ctx.observeStatus(afterStatus);
  ctx.addCheck("stale_release_refused", {
    expected: `Validator refusal alone on the stale approval with Jira status unchanged (still "${before.status}", not "${config.releaseStatus}"); panel shows the stale hold`,
    observed: {
      staleShown,
      outcome: refusal.outcome,
      classification: refusal.classification,
      message: refusal.message,
      signals: refusal.signals,
      statusBefore: before.status,
      statusAfter: afterStatus,
      dialogSeen: refusal.dialogSeen,
    },
    pass: lib.refusalCheckPasses(refusal, before.status, afterStatus, config.releaseStatus) && staleShown,
  });
  ctx.addCheck("stale_refusal_status_unchanged", {
    expected: `Jira status still "${before.status}" (not "${config.releaseStatus}") after the stale refusal`,
    observed: { statusBefore: before.status, statusAfter: afterStatus, releaseStatus: config.releaseStatus },
    pass: lib.statusUnchanged(before.status, afterStatus, config.releaseStatus),
  });
  if (refusal.message) recordRefusal(ctx, refusal);

  await ui.openCalibrationFromLot(state);
  const target = await ui.inspectWithdrawalTarget(state);
  const obsoleteLabel = compact(target.obsoleteLabel);
  const obsoleteKey = obsoleteLabel.split(/\s+/).pop();
  const preWithdrawText = String(target.draftText ?? "");
  const preWithdraw = {
    textKept: /DRAFT CUSTOMER NOTICE/i.test(preWithdrawText) && /held in protected Forge SQL/i.test(preWithdrawText),
    alreadyWithdrawn: /asfound-notice-withdrawn/i.test(preWithdrawText),
  };
  const withdrawLabel = compact(target.withdrawLabel);
  const withdrawKey = withdrawLabel.split(/\s+/).pop();
  if (!state.draftKey || withdrawKey !== state.draftKey) {
    throw new Error(`Refusing to withdraw draft ${withdrawKey || "(missing key)"}: expected step 5 draft ${state.draftKey ?? "(not recorded)"} in the GP-26Q2 row.`);
  }
  const withdrawn = await ui.withdrawDraft(state, ctx, state.draftKey);
  const withdrawnLabel = compact(withdrawn.withdrawnLabel);
  const withdrawnKey = withdrawnLabel.split(/\s+/).pop();
  const afterWithdrawText = String(withdrawn.afterWithdrawText ?? "");
  const afterWithdraw = {
    textKept: /DRAFT CUSTOMER NOTICE/i.test(afterWithdrawText) && /held in protected Forge SQL/i.test(afterWithdrawText),
    labelVisible: /asfound-notice-withdrawn/i.test(afterWithdrawText),
  };
  const keysMatch = Boolean(state.draftKey) && state.draftKey === obsoleteKey && state.draftKey === withdrawKey && state.draftKey === withdrawnKey;
  ctx.addCheck("draft_withdrawn", {
    expected: `Customer B's draft ${state.draftKey ?? "(from step 5)"} is listed as obsolete, then withdrawn, under the same key; the work item keeps its text`,
    observed: {
      draftKeyStep5: state.draftKey ?? null,
      obsoleteKey,
      withdrawKey,
      withdrawnKey,
      preWithdraw,
      afterWithdraw: { textKept: afterWithdraw.textKept },
      withdrawnButton: withdrawnLabel,
    },
    pass: /^Open withdrawn draft /.test(withdrawnLabel) && keysMatch && afterWithdraw.textKept,
  });
  ctx.addCheck("withdrawn_label", {
    expected: "The withdrawn draft Jira work item shows the asfound-notice-withdrawn label",
    observed: {
      labelVisibleOnIssuePage: afterWithdraw.labelVisible,
      note: afterWithdraw.labelVisible ? "found in the visible issue page text" : "label not found in the visible issue page text; confirm manually in Jira",
    },
    pass: afterWithdraw.labelVisible,
    required: false,
  });

  const recordText = await ui.readImpactRecord(state, ctx);
  const withdrawals = lib.parseImpactWithdrawals(recordText);
  const entry = withdrawals.find((item) => item.issueKey === state.draftKey) ?? null;
  const impactPass =
    Boolean(entry) &&
    Boolean(entry.originalRevision) &&
    Boolean(entry.supersedingRevision) &&
    entry.originalRevision !== entry.supersedingRevision &&
    entry.originalHash === lib.HASHES.baseline &&
    entry.supersedingHash === lib.HASHES.correctedExport;
  ctx.revision = entry ? { original: entry.originalRevision, superseding: entry.supersedingRevision } : null;
  ctx.addCheck("impact_record", {
    expected: "Withdrawn customer drafts shows the original and superseding Lab revisions and look-back hashes (baseline then corrected export)",
    observed: entry ?? { withdrawalsFound: withdrawals.length },
    pass: impactPass,
  });

  const afterWithdrawAttempt = await ui.openLotAndAttemptRelease(state, ctx, {
    point: "release attempt after draft withdrawal",
    shot: "refusal-after-withdrawal",
  });
  const beforeAfterWithdraw = afterWithdrawAttempt.before;
  const afterWithdrawRefusal = afterWithdrawAttempt.refusal;
  ctx.observeStatus(beforeAfterWithdraw.status);
  const afterWithdrawStatus = afterWithdrawRefusal.statusAfter;
  ctx.observeStatus(afterWithdrawStatus);
  ctx.addCheck("post_withdrawal_release_refused", {
    expected: `After the draft withdrawal the validator alone still refuses the release, with Jira status unchanged (still "${beforeAfterWithdraw.status}", not "${config.releaseStatus}")`,
    observed: {
      outcome: afterWithdrawRefusal.outcome,
      classification: afterWithdrawRefusal.classification,
      message: afterWithdrawRefusal.message,
      signals: afterWithdrawRefusal.signals,
      statusBefore: beforeAfterWithdraw.status,
      statusAfter: afterWithdrawStatus,
      dialogSeen: afterWithdrawRefusal.dialogSeen,
    },
    pass: lib.refusalCheckPasses(afterWithdrawRefusal, beforeAfterWithdraw.status, afterWithdrawStatus, config.releaseStatus),
  });
  ctx.addCheck("post_withdrawal_status_unchanged", {
    expected: `Jira status still "${beforeAfterWithdraw.status}" (not "${config.releaseStatus}") after the refusal that follows withdrawal`,
    observed: { statusBefore: beforeAfterWithdraw.status, statusAfter: afterWithdrawStatus, releaseStatus: config.releaseStatus },
    pass: lib.statusUnchanged(beforeAfterWithdraw.status, afterWithdrawStatus, config.releaseStatus),
  });
  if (afterWithdrawRefusal.message) recordRefusal(ctx, afterWithdrawRefusal);
  await ui.screenshot(state, ctx, "after-withdrawal-refusal");
}

export async function step10ReapproveRelease(state, ctx) {
  const { config, ui } = state;
  const before = await ui.readCurrentLotPanel(state);
  ctx.observeStatus(before.status);
  const repaired = await ui.repairHold(state, ctx);
  if (repaired.error) throw new Error(repaired.error);
  const renewedResult = await ui.renewApproval(state, ctx);
  if (renewedResult.error) throw new Error(renewedResult.error);
  const renewed = renewedResult.renewed;
  ctx.observeStatus(renewed.status);
  const approvalRecorded =
    /Second-person approval is current|Current approval covers this source/i.test(renewed.allText) &&
    /satisfies the release requirements|Approval applies to this evidence only/i.test(renewed.allText);
  const statusStillUnchanged = lib.statusUnchanged(before.status, renewed.status, config.releaseStatus);
  ctx.addCheck("renewed_approval", {
    expected: "After Repair hold and Approve release, the lot panel shows current second-person approval for the corrected evidence and leaves the lot unreleased with Jira status unchanged",
    observed: {
      header: compact(renewed.headerText, 420),
      source: compact(renewed.sourceTexts.join(" "), 420),
      statusBefore: before.status,
      status: renewed.status,
    },
    pass: approvalRecorded && statusStillUnchanged,
  });
  ctx.addCheck("renewed_approval_status_unchanged", {
    expected: `After Repair hold and Approve release, Jira status is still "${before.status}" and the lot is left unreleased (not "${config.releaseStatus}")`,
    observed: { statusBefore: before.status, statusAfter: renewed.status, releaseStatus: config.releaseStatus },
    pass: statusStillUnchanged,
  });
  await ui.screenshot(state, ctx, "renewed-approval");
  if (!statusStillUnchanged) {
    throw new Error(`Renewed approval left the lot status changed from "${before.status ?? "(unreadable)"}" to "${renewed.status ?? "(unreadable)"}"; refusing the final release transition.`);
  }

  const refusal = await ui.attemptRelease(state, ctx, {
    currentStatus: renewed.status,
    point: "release attempt after renewed approval",
    shot: "release-attempt",
  });
  const afterStatus = refusal.statusAfter;
  ctx.observeStatus(afterStatus);
  if (refusal.message) recordRefusal(ctx, refusal);
  const statusChanged = !lib.sameStatus(renewed.status, afterStatus) && lib.sameStatus(afterStatus, config.releaseStatus);
  ctx.addCheck("release_succeeds", {
    expected: `The Jira transition to "${config.releaseStatus}" succeeds and the lot shows Jira status ${config.releaseStatus}`,
    observed: {
      outcome: refusal.outcome,
      classification: refusal.classification,
      message: refusal.message,
      signals: refusal.signals,
      statusBefore: renewed.status,
      statusAfter: afterStatus,
      dialogSeen: refusal.dialogSeen,
    },
    pass: refusal.outcome === "released" && statusChanged,
  });
  await ui.screenshot(state, ctx, "released");

  if (config.july14Preview) {
    await ui.openSourceAfterRelease(state);
    await previewJulyOnCalibration(state, ctx);
  } else {
    ctx.note("Optional July 14 preview skipped: set REHEARSAL_JULY14_PREVIEW=1 to exercise the Go deeper test after release.");
  }
}

async function previewJulyOnCalibration(state, ctx) {
  const { config, ui } = state;
  const saved = await ui.readCalibrationPanel(state);
  const evidence = saved.evidence;
  const savedCounts = saved.counts;
  ctx.evidenceHash = evidence.hash;
  ctx.counts = {
    measurements: state.measurements ?? null,
    verdicts: savedCounts.verdicts,
    inScope: savedCounts.inScope,
    requireReview: savedCounts.consequence.requireReview,
    shippedCustomers: savedCounts.consequence.shippedLetters,
    unshipped: savedCounts.consequence.unshipped,
  };

  const list = await ui.listOnsetCandidates(state);
  // The direct-link asset-tag event (Panel.tsx:115, 364). EV-0714-LABEL (shared/sample-lab.ts:288-296) shares the
  // date and mentions the audit too, but only Teamwork Graph finds it, two links away.
  const exact = list.find((item) => item.datetime === lib.JULY_14_ONSET && /Direct Jira link/.test(item.text) && /Fixed-asset audit|asset label|asset tag/i.test(item.text));
  const candidate = exact ?? list.find((item) => item.datetime === lib.JULY_14_ONSET && !/Teamwork Graph/i.test(item.text)) ?? null;
  if (!candidate) {
    throw new Error(`No Linked onset candidates entry dated ${lib.JULY_14_ONSET} was found. Entries: ${list.map((item) => `${item.datetime ?? "?"} ${item.text.slice(0, 60)}`).join(" | ")}`);
  }
  const isAssetTag = /Fixed-asset audit|asset label|asset tag/i.test(candidate.text);

  const observedPreview = await ui.clickOnsetMarker(state, ctx, candidate);
  if (observedPreview.error) throw new Error(`The 14 July preview failed: ${observedPreview.error}`);
  const label = lib.parsePreviewLabel(observedPreview.labelText);
  const summaryText = compact(observedPreview.summaryText, 600);
  const counts = lib.parsePreviewCounts(observedPreview.summaryText);
  const previewHash = lib.parsePreviewHash(observedPreview.hashText);
  const previewPass = lib.july14PreviewPass({ isAssetTag, label, counts });
  ctx.counts = {
    measurements: state.measurements ?? null,
    verdicts: {
      stillConforms: counts.stillConforms,
      nowFails: counts.nowFails,
      indeterminate: counts.indeterminate,
    },
    requireReview: label ? label.after : null,
    shippedCustomers: ["C"],
    preview: label,
  };
  ctx.addCheck("preview_july_14", {
    expected: "14 July asset-tag marker: Requiring review 16 to 11, with 54 still conform, 4 now fail, 7 indeterminate",
    observed: {
      candidate: { index: candidate.index, datetime: candidate.datetime, openLabel: candidate.openLabel, isAssetTag, text: candidate.text.slice(0, 200) },
      markerLabel: observedPreview.markerLabel ?? null,
      label,
      counts,
      previewHash,
    },
    pass: previewPass,
  });
  ctx.note(`Preview summary: ${summaryText}`);
  await ui.screenshot(state, ctx, "preview-july14");

  const cleared = await ui.clearPreview(state, ctx);
  const afterClear = cleared.afterClear;
  const savedHash = cleared.savedHash;
  const withdrawnVisible = cleared.withdrawnVisible;
  const withdrawnLabel = cleared.withdrawnLabel;
  const finalLot = cleared.finalLot;
  ctx.observeStatus(finalLot.status);
  const releaseRecorded = lib.sameStatus(finalLot.status, config.releaseStatus);
  ctx.counts = {
    measurements: state.measurements ?? null,
    verdicts: afterClear.verdicts,
    inScope: afterClear.inScope,
    requireReview: afterClear.consequence.requireReview,
    shippedCustomers: afterClear.consequence.shippedLetters,
    unshipped: afterClear.consequence.unshipped,
    preview: label,
  };
  ctx.evidenceHash = savedHash;
  ctx.addCheck("clear_preview", {
    expected: "Clear preview returns to the saved assessment with 16 needing review (49/8/8); the withdrawn draft and the completed release remain recorded",
    observed: {
      countsAfterClear: { verdicts: afterClear.verdicts, requireReview: afterClear.consequence.requireReview, shippedCustomers: afterClear.consequence.shippedLetters },
      savedHash,
      withdrawnDraftButton: withdrawnLabel,
      finalLotStatus: finalLot.status,
    },
    pass:
      afterClear.consequence.requireReview === 16 &&
      afterClear.verdicts.stillConforms === 49 &&
      afterClear.verdicts.nowFails === 8 &&
      afterClear.verdicts.indeterminate === 8 &&
      withdrawnVisible &&
      releaseRecorded,
  });
}

// ---------------------------------------------------------------------------
// Runner


async function loadPlaywright() {
  const failures = [];
  for (const name of ["playwright-core", "playwright"]) {
    try {
      const module = await import(name);
      const playwright = module.chromium ? module : module.default;
      if (playwright?.chromium) {
        const version = playwright.version ?? playwright.chromium.version?.() ?? "unknown";
        return { chromium: playwright.chromium, version, packageName: name };
      }
    } catch (error) {
      failures.push(`${name}: ${compact(error?.message ?? error, 140)}`);
    }
  }
  throw new Error(
    `Playwright is not available for scripts/judge-rehearsal (${failures.join("; ")}). In scripts/judge-rehearsal run: npm install --no-save playwright-core (it lands in scripts/node_modules). Chrome is used by default through its channel; run npx playwright-core install chromium only if you set REHEARSAL_CHANNEL=chromium.`,
  );
}

function gitHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function createStepContext(state, stepNumber) {
  const meta = lib.STEPS[stepNumber - 1];
  return {
    step: stepNumber,
    id: meta.id,
    title: meta.title,
    startedAt: new Date().toISOString(),
    elapsedMs: null,
    screenshot: null,
    screenshots: [],
    counts: null,
    jiraStatus: state.lastStatus ?? null,
    jiraStatusObserved: false,
    evidenceHash: null,
    revision: null,
    refusal: null,
    refusals: [],
    checks: [],
    notes: [],
    error: null,
    addCheck(id, check) {
      this.checks.push({
        id,
        required: check.required !== false,
        pass: check.pass === true,
        expected: check.expected ?? null,
        observed: check.observed ?? null,
      });
      return check.pass === true;
    },
    observeStatus(status) {
      if (typeof status === "string" && status.trim()) {
        this.jiraStatus = status.trim();
        this.jiraStatusObserved = true;
        state.lastStatus = status.trim();
      }
    },
    note(text) {
      this.notes.push(state.log.scrub(text));
    },
    toJSON() {
      return {
        step: this.step,
        id: this.id,
        title: this.title,
        startedAt: this.startedAt,
        elapsedMs: this.elapsedMs,
        screenshot: this.screenshot,
        screenshots: [...this.screenshots],
        counts: this.counts,
        jiraStatus: this.jiraStatus ?? state.lastStatus ?? null,
        jiraStatusObserved: this.jiraStatusObserved,
        evidenceHash: this.evidenceHash,
        revision: this.revision,
        refusal: this.refusal,
        refusals: [...this.refusals].map((refusal) => ({ ...refusal, message: state.log.scrub(refusal.message) })),
        checks: this.checks,
        notes: [...this.notes],
        error: this.error,
        status: lib.stepStatus({ checks: this.checks, error: this.error }),
      };
    },
  };
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const startedAt = new Date().toISOString();
  let config;
  try {
    config = readConfig(process.env);
    const info = await stat(config.profileDir).catch(() => null);
    if (!info || !info.isDirectory()) {
      const error = new Error(`REHEARSAL_PROFILE_DIR does not exist or is not a directory: ${config.profileDir}`);
      error.usage = true;
      throw error;
    }
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }

  const runId = startedAt.replace(/[:.]/g, "-");
  const outDir = path.join(outRoot, runId);
  await mkdir(outDir, { recursive: true });
  const log = createLog(config.site);
  const candidateCommit = gitHead();
  const steps = [];
  const state = {
    config,
    log,
    outDir,
    context: null,
    page: null,
    calibrationKey: null,
    calibrationUrl: null,
    lotUrl: null,
    draftKey: null,
    lastStatus: null,
    measurements: null,
    timing: { linkOpenedAt: null, firstVerdictAt: null, firstRefusalAt: null },
    ui: createBrowserUi(),
    now: () => Date.now(),
  };
  let fatalError = null;
  let playwright = null;
  let summary = null;
  const stepFunctions = [
    [1, step1OpenConfigure],
    [2, step2Preview],
    [3, step3GuidedSetup],
    [4, step4OpenLookBack],
    [5, step5DraftNotice],
    [6, step6FirstRefusal],
    [7, step7ApproveOriginal],
    [8, step8ImportCorrection],
    [9, step9StaleRefusalWithdraw],
    [10, step10ReapproveRelease],
  ];

  log(`Judge rehearsal starting. Site host (masked): ${config.site.maskedHost}. Release status: ${config.releaseStatus}. Candidate commit: ${candidateCommit ?? "unknown"}. Custom correction preview: ${config.customPreview ? "enabled" : "disabled"}. Optional July 14 preview: ${config.july14Preview ? "enabled" : "disabled"}.`);
  try {
    playwright = await loadPlaywright();
    log(`Browser library: ${playwright.packageName} ${playwright.version}; channel ${config.channel}; headed window using the signed-in profile.`);
    state.context = await playwright.chromium.launchPersistentContext(config.profileDir, {
      headless: false,
      channel: config.channel,
      viewport: { width: 1440, height: 1000 },
      timeout: 60000,
    });
    state.page = state.context.pages()[0] ?? (await state.context.newPage());
    state.page.setDefaultTimeout(config.timeouts.action);

    for (const [number, runStep] of stepFunctions) {
      const ctx = createStepContext(state, number);
      const stepStart = Date.now();
      log(`Step ${number}/${stepFunctions.length} ${ctx.title}: start`);
      try {
        await runStep(state, ctx);
      } catch (error) {
        ctx.error = log.scrub(compact(error?.message ?? error, 1200));
        log(`Step ${number} error: ${ctx.error}`);
        // No error screenshot on a login page (it can show the account email) or off the site host.
        let offSite = false;
        try {
          assertOnSite(state.page.url(), config.site);
        } catch {
          offSite = true;
        }
        if (!offSite && !(await looksLikeLogin(state.page))) await screenshot(state, ctx, "error").catch(() => {});
      } finally {
        ctx.elapsedMs = Date.now() - stepStart;
        const record = ctx.toJSON();
        steps.push(record);
        log(`Step ${number}/${stepFunctions.length} ${ctx.title}: ${record.status} (${(ctx.elapsedMs / 1000).toFixed(1)} s)`);
      }
      if (ctx.error) {
        log(`Stopping after Step ${number} because it raised an error. Later steps were not run.`);
        break;
      }
    }
  } catch (error) {
    fatalError = log.scrub(compact(error?.message ?? error, 1200));
    log(`Fatal: ${fatalError}`);
  } finally {
    if (state.context) await state.context.close().catch(() => {});
    const finishedAt = new Date().toISOString();
    // Every string in the summary, including refusal messages and checks[].observed, loses the raw host.
    summary = lib.redactDeep(
      lib.buildSummary({
        candidateCommit,
        startedAt,
        finishedAt,
        siteMasked: config.site.maskedHost,
        releaseStatus: config.releaseStatus,
        steps,
        fatalError,
        playwright: playwright ? `${playwright.packageName} ${playwright.version}` : null,
        timing: state.timing,
        customPreview: config.customPreview,
        july14Preview: config.july14Preview,
      }),
      config.site.host,
    );
    await writeFile(path.join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    await writeFile(path.join(outDir, "summary.md"), lib.renderSummaryMarkdown(summary), "utf8");
    const relative = path.relative(repoRoot, outDir).replace(/\\/g, "/");
    const marks = summary.timing
      ? ` Link to verdict: ${lib.formatMilliseconds(summary.timing.linkToVerdictMs)}; link to first refusal: ${lib.formatMilliseconds(summary.timing.linkToFirstRefusalMs)}.`
      : "";
    log(`Summary: ${summary.outcome}.${marks} Files: ${relative}/summary.json, ${relative}/summary.md, screenshots in the same folder.`);
    await writeFile(path.join(outDir, "run.log"), `${log.lines()}\n`, "utf8");
  }
  return summary.outcome === "PASS" ? 0 : 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(compact(error?.message ?? error, 1500));
      process.exitCode = 1;
    });
}
