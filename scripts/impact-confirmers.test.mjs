import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lookBack } from "../shared/engine.ts";
import { SAMPLES } from "../shared/sample-lab.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(new URL("../forge/package.json", import.meta.url));
const { build } = require("esbuild");
const installed = process.env.REHEARSAL_PLAYWRIGHT;
const { chromium } = await import(installed ? pathToFileURL(resolve(installed)).href : "playwright-core");
const origin = "https://confirmers.invalid";
const account = "fictional:primary&approver";
const second = "fictional:" + "secondapprover".repeat(12);
const denied = "fictional:denied";
const failed = "fictional:failed";
const missing = "fictional:missing";
const name = "Avery Morgan";
const longName = "FictionalApprover".repeat(7);
const reportHash = "a".repeat(64);
const sample = SAMPLES["mass-v2"];
const lab = sample.lab();
const report = lookBack(lab, sample.failure);

const { outputFiles: [bundle] } = await build({
  absWorkingDir: root,
  stdin: {
    resolveDir: resolve(root, "forge"),
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { ImpactRecord } from "./ui/src/Impact.tsx";
      import { theme } from "./ui/src/theme.ts";
      const ids = new URLSearchParams(location.search).getAll("id");
      const evidence = [
        { hash: ${JSON.stringify(reportHash)}, inputs: [], confirmers: ids },
        { hash: "b".repeat(64), inputs: [], confirmers: ids.slice(0, 1) },
      ];
      createRoot(document.querySelector("#root")).render(
        <main className="notebook" style={theme}>
          <div className="notebook-content">
            <ImpactRecord report={${JSON.stringify(report)}} lab={${JSON.stringify(lab)}} holds={[]} evidence={evidence} />
          </div>
        </main>,
      );
    `,
  },
  jsx: "automatic",
  bundle: true,
  write: false,
});
const css = await readFile(resolve(root, "forge/ui/src/styles.css"), "utf8");

test("Impact confirmer browser contracts", async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.REHEARSAL_CHROMIUM,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  t.after(() => browser.close());

  async function record(t, { ids = [account, second], width = 1120, dark = false, pending, secondName = longName } = {}) {
    const calls = [];
    const problems = [];
    const context = await browser.newContext({
      viewport: { width, height: 900 }, offline: true, serviceWorkers: "block",
    });
    t.after(async () => {
      await context.close();
      assert.deepEqual(problems, []);
    });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === "/") {
          await route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en" ${dark ? 'data-color-mode="dark"' : ""}><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><div id="root"></div><script src="/app.js"></script>`,
          });
          return;
        }
        if (url.pathname === "/styles.css") {
          await route.fulfill({ contentType: "text/css", body: css });
          return;
        }
        if (url.pathname === "/app.js") {
          await route.fulfill({ contentType: "text/javascript", body: bundle.text });
          return;
        }
      }
      problems.push(route.request().url());
      await route.abort();
    });
    await context.exposeBinding("lookup", async (_source, action, request) => {
      try {
        assert.equal(action, "fetchProduct");
        assert.equal(request.product, "jira");
        const url = new URL(request.restPath, origin);
        assert.equal(url.pathname, "/rest/api/3/user");
        assert.equal(url.searchParams.size, 1);
        assert.equal(request.fetchRequestInit.method ?? "GET", "GET");
        const id = url.searchParams.get("accountId");
        assert(ids.includes(id));
        calls.push(id);
        if (id === failed) return { status: 200, body: "{invalid JSON" };
        if (id === denied) return { status: 403, body: JSON.stringify({ displayName: "Hidden name" }) };
        if (id === missing) return { status: 200, body: JSON.stringify({ accountId: id, displayName: " " }) };
        const reply = { accountId: id, displayName: id === account ? name : secondName };
        if (id === pending) await new Promise(() => {});
        return { status: 200, body: JSON.stringify(reply) };
      } catch (error) {
        problems.push(String(error));
        throw error;
      }
    });
    await context.addInitScript(() => {
      window.__bridge = { callBridge: (action, request) => window.lookup(action, request) };
      window.print = () => { document.documentElement.dataset.printed = "true"; };
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => problems.push(e.message));
    page.setDefaultTimeout(5000);
    const query = new URLSearchParams(ids.map((id) => ["id", id]));
    await page.goto(`${origin}/?${query}`);
    await page.getByText("Show the record", { exact: true }).press("Enter");
    const evidence = page.locator(".impact-document section").filter({ hasText: "Run " + reportHash });
    await evidence.waitFor();
    return { page, evidence, calls };
  }

  await t.test("names are primary and the same account is fetched once per record", async (t) => {
    const { page, evidence, calls } = await record(t);
    await evidence.getByText(name, { exact: true }).waitFor();
    await evidence.getByText(longName, { exact: true }).waitFor();
    assert.equal(await page.getByText(name, { exact: true }).count(), 2);
    assert.deepEqual(calls.toSorted(), [account, second].toSorted());
  });

  await t.test("the account ID is available on disclosure and absent when collapsed", async (t) => {
    const { evidence } = await record(t);
    const disclosure = evidence.getByLabel(/Avery Morgan.*account ID/i);
    assert.doesNotMatch(await evidence.ariaSnapshot(), /primary&approver/);
    await disclosure.click();
    assert.match(await evidence.ariaSnapshot(), /primary&approver/);
    await disclosure.click();
    assert.doesNotMatch(await evidence.ariaSnapshot(), /primary&approver/);
  });

  await t.test("permission denial, malformed JSON and absent names fall back independently", async (t) => {
    const { evidence } = await record(t, { ids: [denied, failed, missing, account] });
    await evidence.getByText(name, { exact: true }).waitFor();
    for (const id of [denied, failed, missing]) await evidence.getByText(id, { exact: true }).waitFor();
    assert.doesNotMatch(await evidence.ariaSnapshot(), /Hidden name/);
  });

  await t.test("a hung lookup leaves other names, print and download usable", async (t) => {
    const { page, evidence, calls } = await record(t, { pending: second });
    await evidence.getByText(name, { exact: true }).waitFor();
    assert(calls.includes(second));
    await page.getByRole("button", { name: "Print", exact: true }).click();
    await page.locator("html[data-printed]").waitFor();
    await page.emulateMedia({ media: "print" });
    await evidence.getByText("Atlassian account ID: " + second, { exact: true })
      .filter({ visible: true }).waitFor();
    await page.emulateMedia({ media: "screen" });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download", exact: true }).click(),
    ]);
    const html = await readFile(await download.path(), "utf8");
    assert(html.includes(second));
    assert(!html.includes(name));
    assert.match(html, /fictional:primary&amp;approver/);
    await evidence.getByText(second, { exact: true }).filter({ visible: true }).waitFor();
  });

  await t.test("keyboard focus and the accessibility tree expose name, state and ID", async (t) => {
    const { page, evidence } = await record(t, { ids: [account] });
    await evidence.getByText(name, { exact: true }).waitFor();
    const disclosure = evidence.getByLabel(/Avery Morgan.*account ID/i);
    await page.getByText("Show the record", { exact: true }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await disclosure.evaluate((node) => node === document.activeElement), true);
    assert.equal(await disclosure.evaluate((node) => getComputedStyle(node).outlineStyle), "solid");
    await page.keyboard.press("Enter");
    const cdp = await page.context().newCDPSession(page);
    const { root: { nodeId: rootId } } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", {
      nodeId: rootId,
      selector: '.impact-document summary[aria-label^="Avery Morgan"]',
    });
    const { nodes: [node] } = await cdp.send("Accessibility.getPartialAXTree", { nodeId });
    assert.equal(node.role.value, "DisclosureTriangle");
    assert.match(node.name.value, /Avery Morgan.*Atlassian account ID/);
    assert.equal(node.properties.find(({ name }) => name === "expanded")?.value.value, true);
    assert.match(await evidence.ariaSnapshot(), /primary&approver/);
    await page.keyboard.press("Space");
    assert.doesNotMatch(await evidence.ariaSnapshot(), /primary&approver/);
    assert.equal(await disclosure.evaluate((node) => node === document.activeElement), true);
  });

  await t.test("375 px wraps a long display name and its long disclosed ID", async (t) => {
    const { page, evidence } = await record(t, { width: 375 });
    const disclosure = evidence.getByLabel(new RegExp(longName));
    await disclosure.click();
    assert.match(await evidence.ariaSnapshot(), new RegExp(second));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    assert.equal(await evidence.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    const box = await disclosure.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 375 && box.height >= 40);
  });

  const screenshots = process.env.NAMES_SCREENSHOTS;
  if (screenshots) await t.test("capture fictional records", async (t) => {
    await mkdir(screenshots, { recursive: true });
    for (const [label, opts] of [
      ["desktop", { secondName: "Jordan Reyes" }],
      ["dark", { dark: true, secondName: "Jordan Reyes" }],
      ["375px", { width: 375 }],
    ]) {
      const { page, evidence } = await record(t, opts);
      await evidence.getByText(name, { exact: true }).waitFor();
      if (label === "375px") await evidence.getByLabel(new RegExp(longName)).click();
      await evidence.screenshot({ path: resolve(screenshots, label + ".png") });
      await page.screenshot({ path: resolve(screenshots, label + "-full.png"), fullPage: true });
    }
  });
});
