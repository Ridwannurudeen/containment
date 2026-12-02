import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { waitFor } from "@testing-library/dom";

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
            "export const invoke = (...args) => window.testBridge.invoke(...args); export const router = window.testBridge.router; export const view = {theme:{enable:async()=>{}}};",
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
) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "http://localhost",
  });
  windows.push(dom);
  const calls: string[] = [];
  const flags = { fail: false, needsFix: false, unsafe: false };
  const names = [
    "App permissions",
    "Software space",
    "Issue links",
    "Property write",
    "SQL storage",
  ];
  Object.assign(dom.window, {
    testBridge: {
      router: { open: async () => {} },
      async invoke(name: string) {
        calls.push(name);
        if (
          (name === "bootstrap" && loadError && loadError !== "types") ||
          (name === "projectDetails" && loadError === "types")
        )
          return { ok: false, error: `${loadError} could not be read.` };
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
            value: { issueTypes: [{ id: "2", name: "Task" }] },
          };
        if (name === "bootstrap")
          return {
            ok: true,
            value: {
              settings: configured
                ? {
                    projectId: "1",
                    issueTypeId: "2",
                    linkTypeId: "3",
                    policy: "step",
                    writeBack: "system",
                    recordsMode: "jira",
                  }
                : null,
              projects: [
                { id: "1", key: "DEMO", name: "Fictional demo space" },
              ],
              linkTypes: [{ id: "3", name: "Relates" }],
              recordsMode: "jira",
              sample: { count: 16, ready: true },
              failure: { id: "4", key: "DEMO-4" },
            },
          };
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
  return { dom, document, button, results, status, calls, flags, settled };
}

test("Start here explains the non-contributor install/create/fail/watch journey and manual gate", async () => {
  const f = await fixture(false);
  const steps = f.document.querySelectorAll("#start-here > ol.steps > li");
  assert.equal(steps.length, 4);
  assert.match(steps[0].textContent!, /No developer account or\s+contributor/);
  assert.match(steps[1].textContent!, /software space/);
  assert.match(steps[2].textContent!, /Result to Fail/);
  assert.match(steps[3].textContent!, /Look-back panel/);
  assert.equal(
    f.document.querySelectorAll("#gate-title ~ details li").length,
    2,
  );
  assert.equal(f.button.disabled, false);
});

test("Self-test renders all checks and removes stale results when settings are edited", async () => {
  const f = await fixture();
  f.button.click();
  await f.settled();
  assert.equal(f.results.hidden, false);
  assert.equal(f.results.children.length, 5);
  assert.equal(f.document.activeElement, f.results);
  assert.match(f.status.textContent!, /self-test passed/);
  const project = f.document.getElementById("project")!;
  project.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
  assert.equal(f.results.hidden, true);
  assert.equal(f.results.children.length, 0);
  assert.equal(f.button.disabled, true);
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
  assert.equal(f.results.querySelector("img"), null);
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
    assert.equal(f.results.children.length, 5);
    assert.match(f.status.textContent!, /Setup needs attention/);
  });
