import { invoke, router, view } from "@forge/bridge";
import { THERMAL_SAMPLE_NAME } from "../../shared/sample-lab.ts";
import { LEGACY_RELEASE_STATUS, type SiteSettings } from "../src/records.ts";

interface Bootstrap {
  settings: SiteSettings | null;
  projects: { id: string; key: string; name: string }[];
  linkTypes: { id: string; name: string }[];
  recordsMode: SiteSettings["recordsMode"];
  sample: {
    count: number;
    ready: boolean;
    optionalSetup?: boolean;
    id?: string;
    creating?: boolean;
    resetting?: boolean;
    resetRequired?: boolean;
    operation?: string;
    generation?: string;
    resetOperation?: string;
  };
  samples: { id: string; name: string }[];
  defaultSample: string;
  failure: { id: string; key?: string } | null;
}
interface Progress {
  done: boolean;
  message: string;
  operation?: string;
}
interface SelfTest {
  ok: boolean;
  sampleReady: boolean;
  checks: { name: string; ok: boolean; message: string }[];
  /** This build's engine against the frozen reference workbook. */
  reference?: { name: string; ok: boolean; message: string };
  optional?: {
    name: string;
    ok: boolean;
    checked?: boolean;
    message: string;
  }[];
}
type Reply<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: string;
      pending?: "storage";
      retryAfterSeconds?: number;
    };

class StoragePendingError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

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
const verifyGate = document.createElement("button");
verifyGate.id = "verify-gate";
verifyGate.type = "button";
verifyGate.textContent = "Verify on held sample lot";
verifyGate.setAttribute("aria-describedby", "gate-verification-help");
const gateVerificationHelp = document.createElement("p");
gateVerificationHelp.id = "gate-verification-help";
gateVerificationHelp.textContent =
  "This check attempts release on the fictional held sample lot. Run it before approving that lot. Jira must refuse release and leave its status unchanged to verify workflow protection.";
const gateProtection = document.createElement("p");
gateProtection.id = "gate-protection";
gateProtection.setAttribute("role", "status");
gateProtection.setAttribute("aria-live", "polite");
installGate.after(gateVerificationHelp, verifyGate, gateProtection);
const sampleChoice = element<HTMLSelectElement>("sample-choice");
const create = element<HTMLButtonElement>("create");
const run = element<HTMLButtonElement>("run");
const reset = element<HTMLButtonElement>("reset");
const confirmation = element<HTMLInputElement>("confirmation");
const status = element("status");
const problem = element("problem");
const errorText = element("error");
const retry = element<HTMLButtonElement>("retry");
const sampleLab = element("sample-lab");
const openInvestigation = element<HTMLButtonElement>("open-investigation");
const openFailure = element<HTMLButtonElement>("open-failure");
const selfTest = element<HTMLButtonElement>("self-test");
const selfTestResults = element<HTMLOListElement>("self-test-results");
const optionalChecks = element<HTMLDetailsElement>("optional-checks");
const optionalResults = element<HTMLOListElement>("optional-results");
const prepare = element<HTMLButtonElement>("prepare-walkthrough");
const railStates = [...element("setup-rail").querySelectorAll(".rail-state")];
let state: Bootstrap | undefined;
let busy = false;
let dirty = false;
let retryAction: (() => Promise<void>) | undefined;
let projectRequest = 0;
let railRunning = false;

function evidenceReady(sample: Bootstrap["sample"]): boolean {
  return !sample.resetting && !sample.resetRequired && sample.ready;
}

function investigationProject(): string | undefined {
  const projectId = state?.settings?.projectId;
  return state?.projects.find(({ id }) => id === projectId)?.key;
}

async function request<T>(
  name: string,
  payload?: Record<string, unknown>,
): Promise<T> {
  const response = await invoke<Reply<T>>(name, payload);
  const reply = "body" in response ? response.body : response;
  if (!reply.ok) {
    if (reply.pending === "storage")
      throw new StoragePendingError(reply.error, reply.retryAfterSeconds);
    throw new Error(reply.error);
  }
  return reply.value;
}

function controls(): void {
  const sampleStarted =
    !!state?.sample.count ||
    !!state?.sample.creating ||
    !!state?.sample.resetting ||
    !!state?.sample.resetRequired;
  fields.disabled = busy || !state;
  issueType.disabled = busy || !project.value || issueType.options.length <= 1;
  sampleChoice.disabled = busy || !state?.settings || sampleStarted;
  create.disabled =
    busy ||
    !state?.settings ||
    project.value !== state.settings.projectId ||
    !!state.sample.resetting ||
    !!state.sample.resetRequired ||
    dirty ||
    !sampleChoice.value;
  run.disabled =
    busy ||
    !state?.sample.ready ||
    !!state.sample.resetting ||
    !state.failure ||
    dirty;
  reset.disabled =
    busy ||
    !(state?.sample.generation || state?.sample.resetOperation) ||
    confirmation.value !== "RESET";
  confirmation.disabled = busy || !sampleStarted;
  openFailure.disabled = busy || !state || !!state.sample.resetting;
  openInvestigation.hidden = !state || !evidenceReady(state.sample) || !investigationProject();
  openInvestigation.disabled = busy || openInvestigation.hidden;
  retry.disabled = busy;
  installGate.disabled = busy || !state?.settings || dirty;
  verifyGate.disabled =
    busy ||
    !state?.settings ||
    dirty ||
    !state.sample.ready ||
    !!state.sample.optionalSetup ||
    !state.sample.generation ||
    state.sample.id !== "mass-v3" ||
    !!state.sample.resetting ||
    !!state.sample.resetRequired;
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
  const ready = evidenceReady(state.sample);
  const optionalSetup = ready && state.sample.optionalSetup;
  const progress = state.sample.resetting
    ? `${state.sample.count} sample records remain. Reset sample lab resumes deletion.`
    : state.sample.resetRequired
      ? "Use Reset sample lab to remove the incomplete sample."
      : optionalSetup
        ? `${state.sample.count} sample records ready for investigation. Finish optional sample setup for the fictional hold and onset proposal.`
        : state.sample.ready
          ? `${state.sample.count} sample records ready.`
          : !sampleChoice.value
            ? `${state.sample.count} sample records saved. Use Reset sample lab to choose an available sample.`
            : state.sample.count === 0 && state.sample.creating
              ? "Sample setup was started. Create sample lab resumes setup."
              : state.sample.count === 0
                ? state.settings
                  ? "No sample records. Create the fictional sample lab in the saved space."
                  : "Save settings, then create the fictional sample lab."
                : `${state.sample.count} sample records saved. Create sample lab resumes setup.`;
  element("sample-state").textContent =
    state.sample.id === "thermal"
      ? `${THERMAL_SAMPLE_NAME}. ${progress}`
      : progress;
  openFailure.hidden = !state.failure?.key;
  if (state.failure?.key)
    openFailure.textContent = `Open failed calibration ${state.failure.key}`;
  create.textContent = optionalSetup ? "Finish optional sample setup" : "Create sample lab";
  create.classList.toggle("primary", !ready);
  if (ready && sampleLab.previousElementSibling === form) form.before(sampleLab);
  if (!ready && form.previousElementSibling === sampleLab) form.after(sampleLab);
}

function clearSelfTest(): void {
  if (!railRunning) clearRail();
  gateProtection.textContent =
    "Run Self-test to check workflow protection and any recorded Jira refusal.";
  selfTestResults.hidden = true;
  selfTestResults.replaceChildren();
  optionalChecks.hidden = true;
  optionalResults.hidden = true;
  optionalResults.replaceChildren();
}

function clearRail(): void {
  for (const step of railStates) step.textContent = "Not started";
}

async function load(preserve = false): Promise<void> {
  clearSelfTest();
  let next: Bootstrap;
  try {
    next = await request<Bootstrap>("bootstrap");
  } catch (error: unknown) {
    if (preserve || !(error instanceof StoragePendingError)) throw error;
    const waitCountdown = async (seconds: number, label: string) => {
      for (let remaining = seconds; remaining > 0; remaining--) {
        status.textContent = `${label} Retrying in ${remaining} s…`;
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
    };
    const progressKey = (message: string) =>
      message.replace(/\s+Forge SQL DDL cooldown active \(\d+ s\)\.$/, "");
    let pending: StoragePendingError = error;
    let lastProgress = progressKey(error.message);
    let unchanged = 0;
    let cooldownWaits =
      error.retryAfterSeconds && error.retryAfterSeconds > 0 ? 1 : 0;
    for (;;) {
      if (pending.retryAfterSeconds && pending.retryAfterSeconds > 0) {
        await waitCountdown(Math.ceil(pending.retryAfterSeconds), pending.message);
      } else {
        status.textContent = pending.message;
        await new Promise((resolve) => window.setTimeout(resolve, 3000));
      }
      try {
        await request("prepareStorage");
        break;
      } catch (nextError: unknown) {
        if (!(nextError instanceof StoragePendingError)) throw nextError;
        pending = nextError;
        const progress = progressKey(pending.message);
        const advanced = progress !== lastProgress;
        if (advanced) {
          unchanged = 0;
          lastProgress = progress;
        }
        if (pending.retryAfterSeconds && pending.retryAfterSeconds > 0) {
          if (++cooldownWaits > 10) throw pending;
          continue;
        }
        status.textContent = pending.message;
        if (!advanced) unchanged++;
        if (unchanged === 3) throw pending;
      }
    }
    return load(preserve);
  }
  element("storage-note").hidden = next.recordsMode !== "forge-storage";
  if (
    !preserve ||
    JSON.stringify(next.settings) !== JSON.stringify(state?.settings)
  ) {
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
      project.value = "";
      linkType.value = preferred(next.linkTypes, "Relates") ?? "";
    }
    await projectDetails(next.settings?.issueTypeId);
    dirty = false;
  }
  if (
    state?.sample.generation !== next.sample.generation ||
    state?.sample.resetOperation !== next.sample.resetOperation
  )
    confirmation.value = "";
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
  sampleChoice.value = next.sample.id ?? next.defaultSample;
  sampleState();
  status.textContent = "";
  if (
    !preserve &&
    next.sample.operation &&
    !next.sample.resetting &&
    sampleChoice.value
  )
    await progress("createSample", {
      operation: next.sample.operation,
      ...(next.sample.id === "mass-v3" ? { pauseAfterEvidence: true } : {}),
    })();
}

async function action(
  work: () => Promise<void>,
  pending: string,
  focus?: () => HTMLButtonElement,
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
    retryAction = () => action(work, pending, focus);
    errorText.setAttribute("tabindex", "-1");
    errorText.focus();
  } finally {
    if (!state) {
      problem.hidden = false;
      retryAction = () => action(load, "Loading lab settings…");
    }
    busy = false;
    controls();
    if (problem.hidden) focus?.().focus();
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
async function save(): Promise<string> {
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
  return result.message;
}
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  void action(async () => {
    status.textContent = await save();
  }, "Saving settings…", () => openInvestigation.hidden ? create : openInvestigation);
});

function progress(
  name: "createSample" | "resetSample",
  payload: Record<string, string | boolean>,
): () => Promise<void> {
  let reloadOnRetry = false;
  const pauseAfterEvidence = payload.pauseAfterEvidence === true;
  const optionalSetup = payload.optionalSetup === true;
  return async () => {
    if (reloadOnRetry) return load(true);
    clearSelfTest();
    let result: Progress;
    try {
      do {
        result = await request<Progress>(name, payload);
        status.textContent = result.message;
        if (!result.done) {
          if (!result.operation)
            throw new Error(
              "Sample progress could not be verified. Reload to resume setup.",
            );
          payload = { operation: result.operation };
          if (pauseAfterEvidence) payload.pauseAfterEvidence = true;
          if (optionalSetup) payload.optionalSetup = true;
        }
      } while (!result.done);
    } catch (error: unknown) {
      // Refresh ambiguous starts and require a new confirmation after Reset errors.
      reloadOnRetry = name === "resetSample" || !payload.operation;
      if (name === "resetSample") confirmation.value = "";
      try {
        await load(true);
      } catch {
        state = undefined;
        element("sample-state").textContent =
          "Sample progress could not be read. Choose Retry to reload setup.";
      }
      throw error;
    }
    reloadOnRetry = true;
    await load(true);
    if (name === "resetSample") {
      confirmation.value = "";
      element<HTMLDetailsElement>("reset-panel").open = false;
      element("look-back").hidden = true;
    }
    status.textContent = result.message;
  };
}
create.addEventListener("click", () => {
  if (
    !state?.settings ||
    project.value !== state.settings.projectId ||
    !sampleChoice.value
  )
    return;
  const { operation, generation, optionalSetup } = state.sample;
  const sample = sampleChoice.value;
  const payload: Record<string, string | boolean> = optionalSetup && generation
    ? { operation: generation, optionalSetup }
    : operation
      ? { operation }
      : { sample, projectId: project.value };
  if (sample === "mass-v3" && !evidenceReady(state.sample))
    payload.pauseAfterEvidence = true;
  void action(
    progress("createSample", payload),
    "Creating sample lab…",
    () => openInvestigation.hidden ? openFailure : openInvestigation,
  );
});
confirmation.addEventListener("input", controls);
reset.addEventListener("click", () => {
  if (!state || confirmation.value !== "RESET") return;
  const { generation, resetOperation } = state.sample;
  const payload: Record<string, string> | undefined = resetOperation
    ? { operation: resetOperation }
    : generation
      ? { confirmation: confirmation.value, generation }
      : undefined;
  if (payload)
    void action(progress("resetSample", payload), "Resetting sample lab…");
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
openInvestigation.addEventListener("click", () => {
  const projectKey = investigationProject();
  if (projectKey)
    void action(async () => {
      await router.open({ target: "module", moduleKey: "asfound-lab", projectKey });
      status.textContent = "";
    }, "Opening investigation…");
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
verifyGate.addEventListener("click", () => {
  const settings = state?.settings;
  const generation = state?.sample.generation;
  if (verifyGate.disabled || !settings || !generation) return;
  let attempted = false;
  void action(async () => {
    if (attempted) {
      await load(true);
      return;
    }
    attempted = true;
    clearSelfTest();
    const result = await request<{ verified: boolean; message: string }>(
      "verifyReleaseGate",
      {
        generation,
        projectId: settings.projectId,
        issueTypeId: settings.issueTypeId,
        releaseStatus: settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
      },
    );
    gateProtection.textContent = result.message;
    status.textContent = "";
  }, "Checking the held sample lot's release transition…");
});
prepare.addEventListener("click", () => {
  if (!form.reportValidity() || !project.value) return;
  let step = 0;
  let verifyAttempted = false;
  let verified = false;
  const begin = (index: number) => {
    step = index;
    railStates[index].textContent = "In progress";
  };
  void action(async () => {
    if (verifyAttempted) {
      await load(true);
      return;
    }
    clearRail();
    railRunning = true;
    try {
      begin(0);
      if (dirty || project.value !== state?.settings?.projectId) await save();
      railStates[0].textContent = "Done";
      begin(1);
      if (!state) throw new Error("Lab settings have not loaded. Choose Retry to load them.");
      const { count, creating, resetting, resetRequired, id, operation, generation, optionalSetup } = state.sample;
      if (resetting || resetRequired || ((count || creating) && id !== "mass-v3"))
        throw new Error(
          "The hero walkthrough needs the mass-v3 sample. Use Reset sample lab to remove the current sample, then prepare the walkthrough again.",
        );
      if (!evidenceReady(state.sample) || optionalSetup)
        await progress(
          "createSample",
          optionalSetup && generation
            ? { operation: generation, optionalSetup }
            : operation
              ? { operation }
              : { sample: "mass-v3", projectId: project.value },
        )();
      const { settings, sample } = state;
      if (!settings || !evidenceReady(sample) || sample.optionalSetup || sample.id !== "mass-v3" || !sample.generation)
        throw new Error(
          "The mass-v3 sample is not complete. Review Sample lab, then prepare the walkthrough again.",
        );
      railStates[1].textContent = "Done";
      begin(2);
      const gate = await request<{ installed?: boolean; message: string }>("installReleaseGate");
      if (gate.installed !== true) {
        gateProtection.textContent = `Workflow protection is unverified. ${gate.message}`;
        throw new Error(gate.message);
      }
      railStates[2].textContent = "Done";
      begin(3);
      verifyAttempted = true;
      const result = await request<{ verified: boolean; message: string }>(
        "verifyReleaseGate",
        {
          generation: sample.generation,
          projectId: settings.projectId,
          issueTypeId: settings.issueTypeId,
          releaseStatus: settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
        },
      );
      gateProtection.textContent = result.message;
      if (result.verified !== true) throw new Error(result.message);
      verified = true;
      railStates[3].textContent = "Done";
      status.textContent = "Hero walkthrough ready. Open the failed calibration to begin.";
    } catch (error: unknown) {
      railStates[step].textContent = "Stopped";
      throw error;
    } finally {
      railRunning = false;
    }
  }, "Preparing hero walkthrough…", () => (verified ? openFailure : prepare));
});
selfTest.addEventListener("click", () => {
  void action(async () => {
    clearSelfTest();
    const result = await request<SelfTest>("selfTest");
    if (state) {
      const generation = state.sample.generation;
      try {
        await load(true);
      } catch (error: unknown) {
        state = undefined;
        element("sample-state").textContent =
          "Sample progress could not be read. Choose Retry to reload setup.";
        throw error;
      }
      if (state.sample.generation !== generation) {
        status.textContent = "The sample changed. Review the current setup and run Self-test again.";
        return;
      }
    }
    for (const check of [
      ...(result.reference ? [result.reference] : []),
      ...result.checks,
    ]) {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = `${check.name}: ${check.ok ? "passed" : "needs attention"}`;
      const message = document.createElement("p");
      message.textContent = check.message;
      item.append(name, message);
      selfTestResults.append(item);
    }
    for (const check of result.optional ?? []) {
      if (check.name === "Workflow protection")
        gateProtection.textContent = check.message;
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = `${check.name}: ${check.checked === false ? "not checked" : check.ok ? "ready" : "needs attention"}`;
      const message = document.createElement("p");
      message.textContent = check.message;
      item.append(name, message);
      optionalResults.append(item);
    }
    optionalChecks.hidden = !result.optional?.length;
    optionalResults.hidden = optionalChecks.hidden;
    selfTestResults.hidden = false;
    selfTestResults.focus();
    status.textContent = !result.ok
      ? "Setup needs attention. Follow the fixes below, then run Self-test again."
      : result.sampleReady && state?.sample.ready
        ? "Investigation ready. Core setup self-test passed."
        : "Core setup self-test passed. Finish Create sample lab, then run Self-test again.";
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
