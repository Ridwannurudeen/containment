import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { waitFor } from "@testing-library/dom";
import {
  DEFAULT_SAMPLE_ID,
  SAMPLES,
  SELECTABLE_SAMPLES,
} from "../../shared/sample-lab.ts";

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
  saved: Record<string, string> = {},
  sample: { count: number; ready: boolean; id?: string } = {
    count: 16,
    ready: true,
    id: "mass-v2",
  },
) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "http://localhost",
  });
  windows.push(dom);
  const calls: string[] = [];
  const flags = { fail: false, needsFix: false, unsafe: false, loadError };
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
      router: { open: async () => {} },
      async invoke(name: string, payload?: unknown) {
        calls.push(name);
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
                    ...saved,
                  }
                : null,
              projects: [
                { id: "1", key: "DEMO", name: "Fictional demo space" },
                { id: "5", key: "OPS", name: "Fictional operations space" },
              ],
              linkTypes: [
                { id: "7", name: "Blocks" },
                { id: "3", name: "Relates" },
              ],
              recordsMode: "jira",
              sample,
              samples: SELECTABLE_SAMPLES.map((id) => ({
                id,
                name: SAMPLES[id].name,
              })),
              defaultSample: DEFAULT_SAMPLE_ID,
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
  return {
    dom,
    document,
    button,
    results,
    status,
    calls,
    flags,
    mutation,
    settled,
  };
}

test("Start here explains the non-contributor install/create/fail/watch journey and manual gate", async () => {
  const f = await fixture(false);
  const steps = f.document.querySelectorAll("#start-here > ol.steps > li");
  assert.equal(steps.length, 4);
  assert.match(steps[0].textContent!, /No developer account or\s+contributor/);
  assert.match(steps[1].textContent!, /software space/);
  assert.match(steps[2].textContent!, /Result to Fail/);
  assert.match(steps[3].textContent!, /Look-back\s+panel/);
  assert.equal(
    f.document.querySelectorAll("#gate-title ~ details li").length,
    2,
  );
  assert.equal(f.button.disabled, false);
});

test("a fresh site preselects every setup choice and the Done release status without saving", async () => {
  const f = await fixture(false);
  const value = (id: string) =>
    (f.document.getElementById(id) as HTMLInputElement).value;
  await waitFor(() => assert.equal(value("issue-type"), "2"), {
    container: f.document.body,
  });
  assert.equal(value("project"), "1");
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
    true,
  );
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

for (const error of ["SQL", "Jira", "types"] as const)
  test(`successful diagnostics preserve Retry for failed ${error} settings loading`, async () => {
    const f = await fixture(true, error);
    f.button.click();
    await f.settled();
    assert.match(f.status.textContent!, /self-test passed/);
    assert.equal(f.results.children.length, 5);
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
    .querySelectorAll("#start-here > ol.steps > li")[3]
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
    assert.equal(f.results.children.length, 5);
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
    assert.match(
      f.document.getElementById("error")!.textContent!,
      /Connection interrupted/,
    );
  });

test("a reset interrupted after deleting a batch cannot retain passed diagnostics", async () => {
  const f = await fixture();
  f.button.click();
  await f.settled();
  const observed: { hidden: boolean; count: number }[] = [];
  f.mutation.run = async (name) => {
    assert.equal(name, "resetSample");
    observed.push({
      hidden: f.results.hidden,
      count: f.results.children.length,
    });
    if (observed.length === 1)
      return {
        ok: true,
        value: { done: false, message: "Deleted one sample work item." },
      };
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
});

test("Create preselects and recommends mass-v3 and sends the chosen sample", async () => {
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
    ],
  );
  assert.equal(choice.closest("form"), null);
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
  assert.equal(
    JSON.stringify(payloads),
    '[{"sample":"mass-v3"},{"sample":"mass-v2"}]',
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
  assert.equal(JSON.stringify(payloads), '[{"sample":"mass-v2"}]');
});

for (const ready of [false, true])
  test(`an existing thermal site can Reset but cannot Create (ready: ${ready})`, async () => {
    const f = await fixture(true, undefined, {}, {
      count: ready ? 13 : 4,
      ready,
      id: "thermal",
    });
    const button = (id: string) =>
      f.document.getElementById(id) as HTMLButtonElement;
    const choice = f.document.getElementById(
      "sample-choice",
    ) as HTMLSelectElement;
    assert.equal(choice.querySelector('option[value="thermal"]'), null);
    assert.equal(choice.disabled, true);
    assert.equal(button("create").disabled, true);
    assert.equal(button("run").disabled, !ready);
    const sampleState = f.document.getElementById("sample-state")!.textContent!;
    assert.ok(sampleState.includes(SAMPLES.thermal.name), sampleState);
    if (!ready)
      assert.match(sampleState, /Reset sample lab/);
    const confirmation = f.document.getElementById(
      "confirmation",
    ) as HTMLInputElement;
    confirmation.value = "RESET";
    confirmation.dispatchEvent(
      new f.dom.window.Event("input", { bubbles: true }),
    );
    assert.equal(button("reset").disabled, false);
  });
