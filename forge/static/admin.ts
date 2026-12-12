import { invoke, router, view } from "@forge/bridge";
import { THERMAL_SAMPLE_NAME } from "../../shared/sample-lab.ts";
import { LEGACY_RELEASE_STATUS, type SiteSettings } from "../src/records.ts";

interface Bootstrap {
  settings: SiteSettings | null;
  projects: { id: string; key: string; name: string }[];
  linkTypes: { id: string; name: string }[];
  recordsMode: SiteSettings["recordsMode"];
  sample: { count: number; ready: boolean; id?: string };
  samples: { id: string; name: string }[];
  defaultSample: string;
  failure: { id: string; key?: string } | null;
}
interface Progress {
  done: boolean;
  message: string;
}
interface SelfTest {
  ok: boolean;
  checks: { name: string; ok: boolean; message: string }[];
}
type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing admin control ${id}`);
  return found as T;
}
const root = element("admin");
const form = element<HTMLFormElement>("settings-form");
const fields = element<HTMLFieldSetElement>("settings-fields");
const project = element<HTMLSelectElement>("project");
const issueType = element<HTMLSelectElement>("issue-type");
const linkType = element<HTMLSelectElement>("link-type");
const policy = element<HTMLSelectElement>("policy");
const writeBack = element<HTMLSelectElement>("write-back");
const releaseStatus = element<HTMLInputElement>("release-status");
const installGate = element<HTMLButtonElement>("install-gate");
const sampleChoice = element<HTMLSelectElement>("sample-choice");
const create = element<HTMLButtonElement>("create");
const run = element<HTMLButtonElement>("run");
const reset = element<HTMLButtonElement>("reset");
const confirmation = element<HTMLInputElement>("confirmation");
const status = element("status");
const problem = element("problem");
const errorText = element("error");
const retry = element<HTMLButtonElement>("retry");
const openFailure = element<HTMLButtonElement>("open-failure");
const selfTest = element<HTMLButtonElement>("self-test");
const selfTestResults = element<HTMLOListElement>("self-test-results");
let state: Bootstrap | undefined;
let busy = false;
let dirty = false;
let retryAction: (() => Promise<void>) | undefined;
let projectRequest = 0;

async function request<T>(
  name: string,
  payload?: Record<string, unknown>,
): Promise<T> {
  const response = await invoke<Reply<T>>(name, payload);
  const reply = "body" in response ? response.body : response;
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

function controls(): void {
  fields.disabled = busy || !state;
  issueType.disabled = busy || !project.value || issueType.options.length <= 1;
  sampleChoice.disabled = busy || !state?.settings || !!state.sample.count;
  create.disabled = busy || !state?.settings || dirty || !sampleChoice.value;
  run.disabled = busy || !state?.sample.ready || !state.failure || dirty;
  reset.disabled =
    busy || !state?.sample.count || confirmation.value !== "RESET";
  confirmation.disabled = busy || !state?.sample.count;
  openFailure.disabled = busy;
  retry.disabled = busy;
  installGate.disabled = busy || !state?.settings || dirty;
  selfTest.disabled = busy || dirty;
  root.setAttribute("aria-busy", String(busy));
}

/** The entry named `name` (case-insensitive), else the first entry. */
function preferred(values: { id: string; name: string }[], name: string) {
  return (
    values.find((entry) => entry.name.toLowerCase() === name.toLowerCase()) ??
    values[0]
  )?.id;
}

function options(
  select: HTMLSelectElement,
  values: { id: string; name: string }[],
  prompt: string,
): void {
  select.replaceChildren(
    new Option(prompt, ""),
    ...values.map((entry) => new Option(entry.name, entry.id)),
  );
}

async function projectDetails(selected = ""): Promise<void> {
  const sequence = ++projectRequest;
  const selectedProject = project.value;
  options(
    issueType,
    [],
    selectedProject ? "Loading work-item types…" : "Choose a space first",
  );
  controls();
  if (!selectedProject) return;
  const result = await request<{ issueTypes: { id: string; name: string }[] }>(
    "projectDetails",
    { projectId: selectedProject },
  );
  if (sequence !== projectRequest || project.value !== selectedProject) return;
  options(
    issueType,
    result.issueTypes,
    result.issueTypes.length
      ? "Choose a work-item type"
      : "No available work-item types",
  );
  issueType.value = selected || (preferred(result.issueTypes, "Task") ?? "");
  controls();
}

function sampleState(): void {
  if (!state) return;
  const progress =
    state.sample.count === 0
      ? state.settings
        ? "No sample records. Create the fictional sample lab in the saved space."
        : "Save settings, then create the fictional sample lab."
      : state.sample.ready
        ? `${state.sample.count} sample records ready.`
        : sampleChoice.value
          ? `${state.sample.count} sample records saved. Create sample lab resumes setup.`
          : `${state.sample.count} sample records saved. Use Reset sample lab to choose an available sample.`;
  element("sample-state").textContent =
    state.sample.count && state.sample.id === "thermal"
      ? `${THERMAL_SAMPLE_NAME}. ${progress}`
      : progress;
  openFailure.hidden = !state.failure?.key;
  if (state.failure?.key)
    openFailure.textContent = `Open failed calibration ${state.failure.key}`;
}

function clearSelfTest(): void {
  selfTestResults.hidden = true;
  selfTestResults.replaceChildren();
}

async function load(preserve = false): Promise<void> {
  clearSelfTest();
  const next = await request<Bootstrap>("bootstrap");
  element("storage-note").hidden = next.recordsMode !== "forge-storage";
  if (!preserve) {
    options(
      project,
      next.projects.map((entry) => ({
        id: entry.id,
        name: `${entry.name} (${entry.key})`,
      })),
      next.projects.length
        ? "Choose a software space"
        : "No software spaces available",
    );
    options(
      linkType,
      next.linkTypes,
      next.linkTypes.length
        ? "Choose an existing link type"
        : "No work-item link types available",
    );
    if (next.settings) {
      project.value = next.settings.projectId;
      linkType.value = next.settings.linkTypeId;
      policy.value = next.settings.policy;
      writeBack.value = next.settings.writeBack;
      releaseStatus.value =
        next.settings.releaseStatus ?? LEGACY_RELEASE_STATUS;
    } else {
      project.value = next.projects[0]?.id ?? "";
      linkType.value = preferred(next.linkTypes, "Relates") ?? "";
    }
    await projectDetails(next.settings?.issueTypeId);
    dirty = false;
  }
  state = next;
  sampleChoice.replaceChildren(
    ...next.samples.map(
      (entry) =>
        new Option(
          entry.id === next.defaultSample
            ? `${entry.name} (recommended)`
            : entry.name,
          entry.id,
        ),
    ),
  );
  sampleChoice.value = next.sample.count
    ? (next.sample.id ?? "")
    : next.defaultSample;
  sampleState();
  status.textContent = "";
}

async function action(
  work: () => Promise<void>,
  pending: string,
): Promise<void> {
  if (busy) return;
  busy = true;
  problem.hidden = true;
  status.textContent = pending;
  controls();
  try {
    await work();
    if (!state)
      errorText.textContent =
        "Lab settings have not loaded. Choose Retry to load them.";
    retryAction = undefined;
  } catch (error: unknown) {
    errorText.textContent =
      error instanceof Error
        ? error.message
        : "The action failed. Retry the action.";
    status.textContent = "";
    problem.hidden = false;
    retryAction = () => action(work, pending);
    errorText.setAttribute("tabindex", "-1");
    errorText.focus();
  } finally {
    if (!state) {
      problem.hidden = false;
      retryAction = () => action(load, "Loading lab settings…");
    }
    busy = false;
    controls();
  }
}

form.addEventListener("input", () => {
  dirty = true;
  clearSelfTest();
  controls();
});
project.addEventListener("change", () => {
  dirty = true;
  void action(async () => {
    await projectDetails();
    status.textContent = "";
  }, "Loading work-item types…");
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  void action(async () => {
    clearSelfTest();
    const result = await request<{ message: string }>("saveSettings", {
      projectId: project.value,
      issueTypeId: issueType.value,
      linkTypeId: linkType.value,
      policy: policy.value,
      writeBack: writeBack.value,
      releaseStatus: releaseStatus.value,
    });
    dirty = false;
    await load(true);
    status.textContent = result.message;
  }, "Saving settings…");
});

async function progress(name: "createSample" | "resetSample"): Promise<void> {
  clearSelfTest();
  let result: Progress;
  do {
    result = await request<Progress>(
      name,
      name === "resetSample"
        ? { confirmation: confirmation.value }
        : { sample: sampleChoice.value },
    );
    status.textContent = result.message;
  } while (!result.done);
  await load(true);
  if (name === "resetSample") {
    confirmation.value = "";
    element<HTMLDetailsElement>("reset-panel").open = false;
    element("look-back").hidden = true;
  }
  status.textContent = result.message;
}
create.addEventListener("click", () => {
  void action(() => progress("createSample"), "Creating sample lab…");
});
confirmation.addEventListener("input", controls);
reset.addEventListener("click", () => {
  if (confirmation.value !== "RESET") return;
  void action(() => progress("resetSample"), "Resetting sample lab…");
});
run.addEventListener("click", () => {
  void action(async () => {
    clearSelfTest();
    const result = await request<{
      counts: {
        "still conforms": number;
        "now fails": number;
        indeterminate: number;
      };
      policy: string;
      hash: string;
    }>("runLookBack");
    const output = element("look-back");
    output.textContent = `${result.counts["still conforms"]} still conform; ${result.counts["now fails"]} now fail; ${result.counts.indeterminate} indeterminate. Policy: ${result.policy}. Evidence hash: ${result.hash}.`;
    output.hidden = false;
    status.textContent = "Sample look-back saved.";
  }, "Running sample look-back…");
});
openFailure.addEventListener("click", () => {
  const key = state?.failure?.key;
  if (key)
    void action(async () => {
      await router.open(`/browse/${encodeURIComponent(key)}`);
      status.textContent = "";
    }, "Opening failed calibration…");
});
retry.addEventListener("click", () => {
  void retryAction?.();
});
installGate.addEventListener("click", () => {
  void action(async () => {
    clearSelfTest();
    const result = await request<{ message: string }>("installReleaseGate");
    status.textContent = result.message;
  }, "Installing release gate…");
});
selfTest.addEventListener("click", () => {
  void action(async () => {
    clearSelfTest();
    const result = await request<SelfTest>("selfTest");
    for (const check of result.checks) {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = `${check.name}: ${check.ok ? "passed" : "needs attention"}`;
      const message = document.createElement("p");
      message.textContent = check.message;
      item.append(name, message);
      selfTestResults.append(item);
    }
    selfTestResults.hidden = false;
    selfTestResults.focus();
    status.textContent = result.ok
      ? "Setup self-test passed."
      : "Setup needs attention. Follow the fixes below, then run Self-test again.";
  }, "Checking lab setup…");
});

void view.theme.enable().catch(() => {
  document.documentElement.dataset.colorMode = window.matchMedia(
    "(prefers-color-scheme: dark)",
  ).matches
    ? "dark"
    : "light";
});
void action(load, "Loading lab settings…");
