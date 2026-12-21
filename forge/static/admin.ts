import { invoke, requestTeamworkGraph, router, view } from "@forge/bridge";
import { THERMAL_SAMPLE_NAME } from "../../shared/sample-names.ts";
import type { LookBackReport } from "../../shared/engine.ts";
import { LEGACY_RELEASE_STATUS, SETTINGS_CHANGED, type SiteSettings } from "../src/records.ts";
import type { InvestigationPreview } from "../src/index.ts";
import { discoverIssueIds } from "../ui/src/graph.ts";
import { consequence, date, needsReview, number, ONSETS, reviewChange } from "../ui/src/lookback.ts";
import type { adminReplies, Bootstrap } from "../ui/src/admin-replies.ts";
import {
  decodeReply, replyError, PLATFORM_WRITE_ERROR, PlatformReplyError,
  type Payload, type ReplyValue,
} from "../ui/src/platform-reply.ts";

type Progress = ReplyValue<(typeof adminReplies)["createSample"]>;
interface OptionalCheck {
  name: string;
  ok: boolean;
  checked?: boolean;
  /** Set by the browser Teamwork Graph probe when an empty answer proves nothing. */
  inconclusive?: boolean;
  message: string;
}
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
const LEGAL_LINKS = {
  "privacy-link": "https://ridwannurudeen.github.io/containment-legal/privacy",
  "terms-link": "https://ridwannurudeen.github.io/containment-legal/terms",
};
for (const [id, url] of Object.entries(LEGAL_LINKS)) {
  const link = element<HTMLAnchorElement>(id);
  link.setAttribute("href", url);
  link.addEventListener("click", (event) => {
    event.preventDefault();
    void router.open(url);
  });
}

const root = element("admin");
const form = element<HTMLFormElement>("settings-form");
const fields = element<HTMLFieldSetElement>("settings-fields");
const advancedSettings = element<HTMLDetailsElement>("advanced-settings");
const project = element<HTMLSelectElement>("project");
const createSpace = element<HTMLButtonElement>("create-space");
const createSpaceStatus = element("create-space-status");
const createSpaceAnnouncement = element("create-space-announcement");
const issueType = element<HTMLSelectElement>("issue-type");
const linkType = element<HTMLSelectElement>("link-type");
const policy = element<HTMLSelectElement>("policy");
const writeBack = element<HTMLSelectElement>("write-back");
const releaseStatus = element<HTMLInputElement>("release-status");
const additionalStatuses = element<HTMLTextAreaElement>("additional-release-statuses");
const approverGroup = element<HTMLInputElement>("approver-group");
const refusalStatuses = element<HTMLTextAreaElement>("refusal-statuses");
const saveButton = element<HTMLButtonElement>("save");
const conflicts = element("customer-conflicts");
const conflictList = element<HTMLUListElement>("conflict-list");
const releaseGate = element<HTMLElement>("release-gate");
const installGate = element<HTMLButtonElement>("install-gate");
const verifyGate = element<HTMLButtonElement>("verify-gate");
const gateProtection = element("gate-protection");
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
const previewButton = element<HTMLButtonElement>("preview-investigation-button");
const previewCorrectionButton = element<HTMLButtonElement>("preview-correction-button");
const previewReport = element<HTMLDivElement>("preview-report");
const checkWorkflow = element<HTMLButtonElement>("check-workflow");
// Keep the two original help text nodes when removing the separator.
element("setup-rail-help").querySelector("br")!.remove();
const massOnly = document.querySelectorAll<HTMLElement>("[data-mass]");
const railStates = [...element("setup-rail").querySelectorAll(".rail-state")];
let state: Bootstrap | undefined;
let freshProject: Bootstrap["projects"][number] | undefined;
let nonMassSample = false;
let busy = false;
let dirty = false;
let retryAction: (() => Promise<void>) | undefined;
let projectRequest = 0;
let railRunning = false;
let setupVerified = false;

function evidenceReady(sample: Bootstrap["sample"]): boolean {
  return !sample.resetting && !sample.resetRequired && sample.ready;
}

function investigationProject(): string | undefined {
  const projectId = state?.settings?.projectId;
  return state?.projects.find(({ id }) => id === projectId)?.key;
}

async function request<K extends keyof typeof adminReplies>(name: K, payload?: Payload) {
  const [response, { adminReplies: contract }] = await Promise.all([
    invoke<unknown>(name, payload),
    import("../ui/src/admin-replies.ts"),
  ]).catch(() => {
    throw replyError(name, payload);
  });
  const reply = decodeReply(contract, name, response, payload);
  if (!reply.ok) {
    if (reply.pending === "storage")
      throw new StoragePendingError(reply.error, reply.retryAfterSeconds);
    throw new Error(reply.error);
  }
  return reply.value;
}

function sampleStarted(sample?: Bootstrap["sample"]): boolean {
  return !!(sample?.count || sample?.ready || sample?.creating || sample?.resetting || sample?.resetRequired);
}

function showCreateSpaceStatus(message: string): void {
  createSpaceStatus.textContent = message;
  createSpaceAnnouncement.textContent = message;
}

function controls(loading = false): void {
  const started = sampleStarted(state?.sample);
  const hide = state
    ? (started ? state.sample.id : sampleChoice.value) !== "mass-v3"
    : loading || nonMassSample || (prepare.hidden && (busy || sampleChoice.options.length > 0));
  if (prepare.hidden !== hide) {
    for (const hint of document.querySelectorAll<HTMLElement>("[data-hint]"))
      [hint.textContent, hint.dataset.hint] = [hint.dataset.hint!, hint.textContent!];
  }
  for (const control of massOnly) control.hidden = hide;
  if (hide) {
    checkWorkflow.removeAttribute("aria-describedby");
    if (shownPreview) {
      shownPreview = undefined;
      previewReport.replaceChildren();
      previewReport.hidden = true;
    }
  } else {
    checkWorkflow.setAttribute("aria-describedby", "setup-rail-help");
  }
  fields.disabled = busy || !state;
  createSpace.hidden = !state || !!state.settings || started;
  createSpace.disabled = busy || createSpace.hidden;
  if (createSpace.hidden) showCreateSpaceStatus("");
  previewButton.disabled = busy;
  previewCorrectionButton.disabled = busy;
  const missingType = !!project.value && !issueType.value;
  saveButton.disabled = missingType;
  checkWorkflow.disabled = busy || !state || missingType;
  prepare.disabled = missingType;
  issueType.disabled = busy || !project.value || issueType.options.length <= 1;
  sampleChoice.disabled = busy || !state?.settings || started;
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
  confirmation.disabled = busy || !started;
  openFailure.disabled = busy || !state || !!state.sample.resetting;
  openInvestigation.hidden = !state || !evidenceReady(state.sample) || !investigationProject();
  openInvestigation.disabled = busy || openInvestigation.hidden;
  const primary = !hide
    ? setupVerified && !openFailure.hidden
      ? openFailure
      : prepare
    : openInvestigation.hidden ? saveButton : openInvestigation;
  for (const button of [prepare, openFailure, openInvestigation, saveButton])
    button.classList.toggle("primary", button === primary);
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
  releaseGate.hidden = !state?.settings;
  selfTest.disabled = busy || dirty || (!!state && !state.settings);
  for (const button of conflictList.querySelectorAll("button"))
    button.disabled = busy;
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

async function projectDetails(selected = "", failOnEmpty = true): Promise<void> {
  const sequence = ++projectRequest;
  const selectedProject = project.value;
  options(
    issueType,
    [],
    selectedProject ? "Loading work-item types…" : "Choose a space first",
  );
  controls();
  if (!selectedProject) return;
  const result = await request(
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
  issueType.value = result.issueTypes.length
    ? selected || (preferred(result.issueTypes, "Task") ?? "")
    : "";
  controls();
  if (!result.issueTypes.length && failOnEmpty) {
    const next = selected ? "check again." : "check again or select another space.";
    throw new Error(`No work-item types are available yet. Choose Retry to ${next}`);
  }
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
  element("open-failure-help").hidden = openFailure.hidden;
  if (state.failure?.key)
    openFailure.textContent = `Open failed calibration ${state.failure.key}`;
  create.textContent = optionalSetup ? "Finish optional sample setup" : "Create sample lab";
  if (ready && sampleLab.previousElementSibling === form) form.before(sampleLab);
  if (!ready && form.previousElementSibling === sampleLab) form.after(sampleLab);
}

/** Non-blank lines of `field`, with its validity set to the backend's limits. */
function statusLines(field: HTMLTextAreaElement, reserved = ""): string[] {
  const lines = field.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const seen = new Set(reserved.trim() ? [reserved.trim().toLowerCase()] : []);
  const repeated = lines.find((line) => {
    const key = line.toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
  field.setCustomValidity(
    lines.length > 50
      ? "List at most 50 statuses."
      : lines.some((line) => line.length > 255)
        ? "Each status must be 255 characters or fewer."
        : lines.some((line) => /[\u0000-\u001f\u007f]/.test(line))
          ? "A status cannot contain tabs or control characters."
          : repeated
            ? `List "${repeated}" once${reserved.trim() ? ", and not as the release status" : ""}.`
            : "",
  );
  return lines;
}

/** The optional settings; blank ones are omitted so saved settings stay unchanged. */
function optionalSettings(): Partial<SiteSettings> {
  const additional = statusLines(additionalStatuses, releaseStatus.value);
  const refusal = statusLines(refusalStatuses);
  const group = approverGroup.value.trim();
  return {
    ...(additional.length ? { additionalReleaseStatuses: additional } : {}),
    ...(group ? { approverGroup: group } : {}),
    ...(refusal.length ? { refusalStatuses: refusal } : {}),
  };
}

function renderConflicts(list: NonNullable<Bootstrap["lotCustomerConflicts"]>): void {
  conflictList.replaceChildren(
    ...list.map((conflict) => {
      const item = document.createElement("li");
      const label = document.createElement("p");
      label.textContent = `Lot ${conflict.lotId}${conflict.issueKey ? ` (${conflict.issueKey})` : ""}`;
      const review = document.createElement("button");
      review.type = "button";
      review.textContent = "Review customer";
      review.setAttribute("aria-label", `Review customer for lot ${conflict.lotId}`);
      review.addEventListener("click", () => reviewConflict(conflict, item, review));
      item.append(label, review);
      return item;
    }),
  );
  conflicts.hidden = !list.length;
}

function nextConflictFocus(): HTMLButtonElement {
  return conflictList.querySelector("button") ?? saveButton;
}

function reviewConflict(
  conflict: NonNullable<Bootstrap["lotCustomerConflicts"]>[number],
  item: HTMLLIElement,
  review: HTMLButtonElement,
): void {
  let first: HTMLButtonElement | undefined;
  void action(async () => {
    const found = await request("legacyLotCustomer", {
      issueId: conflict.issueId,
    });
    if (!found || "resolved" in found) {
      await load(true);
      status.textContent = `Lot ${conflict.lotId} no longer has a customer conflict.`;
      return;
    }
    const details = document.createElement("dl");
    details.id = `conflict-${conflict.issueId}`;
    const entry = (term: string, value: string) => {
      const name = document.createElement("dt");
      name.textContent = term;
      const text = document.createElement("dd");
      text.textContent = value;
      details.append(name, text);
    };
    entry("Jira value", found.jiraCustomer);
    entry("Lab record value", found.sqlCustomer);
    if (found.previous) entry("Earlier Jira value", found.previous.jiraCustomer);
    const choices = document.createElement("div");
    choices.className = "actions";
    for (const [use, text] of [["jira", "Keep Jira value"], ["sql", "Keep lab value"]] as const) {
      const choice = document.createElement("button");
      choice.type = "button";
      choice.textContent = text;
      choice.setAttribute("aria-describedby", details.id);
      choice.addEventListener("click", () => resolveConflict(conflict, found.version, use));
      choices.append(choice);
    }
    first = choices.querySelector("button") ?? undefined;
    review.remove();
    item.append(details, choices);
    status.textContent = `Choose which customer lot ${conflict.lotId} keeps.`;
  }, `Reading lot ${conflict.lotId}'s customers…`, () =>
    first ?? (review.isConnected ? review : nextConflictFocus()));
}

function resolveConflict(
  conflict: NonNullable<Bootstrap["lotCustomerConflicts"]>[number],
  version: string,
  use: "jira" | "sql",
): void {
  let attempted = false;
  void action(async () => {
    if (attempted) {
      await load(true);
      return;
    }
    attempted = true;
    await request("legacyLotCustomer", { issueId: conflict.issueId, use, version });
    await load(true);
    status.textContent = `Lot ${conflict.lotId} now keeps the ${use === "jira" ? "Jira" : "SQL"} customer.`;
  }, "Saving the customer choice…", nextConflictFocus);
}

const GRAPH_PREVIEW =
  "Teamwork Graph is an Atlassian Preview feature: availability depends on the site, user consent and graph access, so other people can see different results. Look-back uses directly linked Jira evidence without it.";

/** Replaces the backend's unchecked Teamwork Graph row with a live query run as the current user. */
async function graphProbe(check: OptionalCheck): Promise<OptionalCheck> {
  const failure = state?.failure;
  if (!state || !failure || !evidenceReady(state.sample) || state.recordsMode !== "jira")
    return check;
  const target = failure.key ?? "the failed sample calibration";
  let timer: number | undefined;
  try {
    const discovery = await Promise.race([
      discoverIssueIds(
        {
          async cloudId() {
            const { cloudId } = await view.getContext();
            if (!cloudId) throw new Error("The site id is unavailable.");
            return cloudId;
          },
          query: requestTeamworkGraph,
        },
        failure.id,
        { secondHop: false },
      ),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(
          () => reject(new Error("The Teamwork Graph did not answer within 10 seconds.")),
          10_000,
        );
      }),
    ]);
    const linked = discovery.candidates.filter(
      (candidate) => candidate.relation === "linked",
    );
    const hierarchy = discovery.hierarchyUnavailable
      ? " Graph hierarchy not available, so same-parent items are not read; linked items still are."
      : "";
    return discovery.candidates.length
      ? {
          name: check.name,
          ok: true,
          message: `Live browser probe: the Teamwork Graph answered as you with ${linked.length || discovery.candidates.length} work item${(linked.length || discovery.candidates.length) === 1 ? "" : "s"} ${linked.length ? "linked to" : "related to"} ${target}.${hierarchy} ${GRAPH_PREVIEW}`,
        }
      : {
          name: check.name,
          ok: false,
          inconclusive: true,
          message: `Live browser probe: the Teamwork Graph answered as you but listed no work items linked to ${target}, although the sample links it to the reference standard it calibrates in Jira. A disabled graph scope or missing consent also returns an empty answer, so Graph context is not confirmed.${hierarchy} ${GRAPH_PREVIEW}`,
        };
  } catch (error: unknown) {
    return {
      name: check.name,
      ok: false,
      message: `Live browser probe: ${error instanceof Error ? error.message : "The Teamwork Graph query failed."} ${GRAPH_PREVIEW}`,
    };
  } finally {
    window.clearTimeout(timer);
  }
}

function clearSelfTest(): void {
  setupVerified = false;
  clearSelfTestResults();
}

function clearSelfTestResults(): void {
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

async function load(preserve = false, recoverFreshSpace = false): Promise<void> {
  const previous = state;
  clearSelfTest();
  let next: Bootstrap;
  try {
    next = recoverFreshSpace
      ? await request("bootstrap", { recoverFreshSpace: true })
      : await request("bootstrap");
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
    return load(preserve, recoverFreshSpace);
  }
  const recovered = recoverFreshSpace && !next.settings ? next.recoveredProject : undefined;
  if (recoverFreshSpace && !next.settings) freshProject = recovered;
  const confirmed = freshProject;
  if (confirmed && (!next.settings || next.settings.projectId === confirmed.id) &&
      !next.projects.some(({ id }) => id === confirmed.id))
    next = { ...next, projects: [...next.projects, confirmed] };
  nonMassSample = (next.sample.id ?? next.defaultSample) !== "mass-v3";
  element("storage-note").hidden = next.recordsMode !== "forge-storage";
  const resetFields = !preserve || JSON.stringify(next.settings) !== JSON.stringify(previous?.settings);
  const previousProject = project.value;
  options(
    project,
    next.projects.map(({ id, name, key }) => ({ id, name: `${name} (${key})` })),
    next.projects.length ? "Choose a software space" : "No software spaces available",
  );
  project.value = (resetFields ? next.settings?.projectId : previousProject) || recovered?.id || "";
  if (project.selectedIndex < 0) project.selectedIndex = 0;
  const selectedRecovery = recovered && project.value === recovered.id ? recovered : undefined;
  if (resetFields) {
    options(
      linkType,
      next.linkTypes,
      next.linkTypes.length
        ? "Choose an existing link type"
        : "No work-item link types available",
    );
    if (next.settings) {
      linkType.value = next.settings.linkTypeId;
      policy.value = next.settings.policy;
      writeBack.value = next.settings.writeBack;
      releaseStatus.value =
        next.settings.releaseStatus ?? LEGACY_RELEASE_STATUS;
      additionalStatuses.value = (next.settings.additionalReleaseStatuses ?? []).join("\n");
      approverGroup.value = next.settings.approverGroup ?? "";
      refusalStatuses.value = (next.settings.refusalStatuses ?? []).join("\n");
      if (policy.value !== "step" || writeBack.value !== "system" ||
          additionalStatuses.value || approverGroup.value || refusalStatuses.value)
        advancedSettings.open = true;
    } else {
      linkType.value = preferred(next.linkTypes, "Relates") ?? "";
      additionalStatuses.value = "";
      approverGroup.value = "";
      refusalStatuses.value = "";
    }
    optionalSettings();
    // Settings are incomplete until their saved work-item types load.
    state = undefined;
    await projectDetails(next.settings?.issueTypeId, false);
    dirty = false;
  } else if (project.value !== previousProject || (recoverFreshSpace && project.value && !issueType.value)) {
    await projectDetails("", false);
  }
  if (selectedRecovery) {
    dirty = true;
    showCreateSpaceStatus(issueType.value
      ? `${selectedRecovery.name} (${selectedRecovery.key}) selected.`
      : `${selectedRecovery.name} (${selectedRecovery.key}) selected. Work-item types unavailable.`);
  }
  if (
    previous?.sample.generation !== next.sample.generation ||
    previous?.sample.resetOperation !== next.sample.resetOperation
  )
    confirmation.value = "";
  const picked = preserve && !sampleStarted(previous?.sample) && !sampleStarted(next.sample) && sampleChoice.value;
  state = next;
  renderConflicts(next.lotCustomerConflicts ?? []);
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
  sampleChoice.value = picked || "";
  sampleChoice.value ||= next.sample.id ?? next.defaultSample;
  sampleState();
  controls();
  if (project.value && issueType.options.length <= 1) {
    const savedSpace = !!next.settings && next.settings.projectId === project.value;
    const message = `No work-item types are available to you in the ${savedSpace ? "saved" : "selected"} space. Retry or choose another space.`;
    errorText.textContent = message;
    status.textContent = "";
    retry.textContent = "Retry";
    retryAction = () => action(async () => {
      const selected = next.settings && next.settings.projectId === project.value
        ? next.settings.issueTypeId
        : "";
      await projectDetails(selected, true);
      if (selectedRecovery && project.value === selectedRecovery.id)
        showCreateSpaceStatus(`${selectedRecovery.name} (${selectedRecovery.key}) selected.`);
      status.textContent = "";
    }, "Loading work-item types…", () => project);
    problem.hidden = false;
  } else status.textContent = "";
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
  focus?: () => HTMLElement,
  recoverFreshSpace = false,
  validate?: () => boolean,
): Promise<void> {
  if (busy || (validate && !validate())) return;
  busy = true;
  problem.hidden = true;
  status.textContent = pending;
  controls(work === load);
  let reloadOnly = false;
  try {
    await work();
    if (!state)
      errorText.textContent =
        "Lab settings have not loaded. Choose Retry to load them.";
    if (problem.hidden) retryAction = undefined;
  } catch (error: unknown) {
    errorText.textContent =
      error instanceof Error
        ? error.message
        : "The action failed. Retry the action.";
    status.textContent = "";
    problem.hidden = false;
    reloadOnly = error instanceof Error && (error.message === SETTINGS_CHANGED ||
      (error instanceof PlatformReplyError && error.message === PLATFORM_WRITE_ERROR));
    retry.textContent = reloadOnly ? "Reload" : "Retry";
    retryAction = reloadOnly
      ? () => action(() => load(true, recoverFreshSpace), "Reloading lab settings…", () => recoverFreshSpace ? project : saveButton)
      : () => action(work, pending, focus, recoverFreshSpace, validate);
    errorText.setAttribute("tabindex", "-1");
    errorText.focus();
  } finally {
    if (!state) {
      problem.hidden = false;
      if (!reloadOnly) retryAction = () => action(load, "Loading lab settings…");
    }
    busy = false;
    controls();
    if (problem.hidden) focus?.().focus();
  }
}

form.addEventListener("invalid", ({ target }) => {
  if (!(target instanceof HTMLElement) || !advancedSettings.contains(target)) return;
  advancedSettings.open = true;
  if (form.querySelector("input:invalid, select:invalid, textarea:invalid") === target)
    target.focus();
}, true);
form.addEventListener("input", () => {
  optionalSettings();
  dirty = true;
  status.textContent = "";
  clearSelfTest();
  controls();
});
createSpace.addEventListener("click", () => {
  if (createSpace.disabled) return;
  void action(async () => {
    if (createSpace.hidden) return;
    showCreateSpaceStatus(freshProject
      ? "Loading work-item types…"
      : "Creating the Jira software space…");
    try {
      freshProject ??= (await request("createProject")).project;
      const { id, key, name } = freshProject;
      const label = `${name} (${key})`;
      if (![...project.options].some((option) => option.value === id))
        project.add(new Option(label, id));
      project.options[0].text = "Choose a software space";
      project.value = id;
      dirty = true;
      clearSelfTest();
      showCreateSpaceStatus("Loading work-item types…");
      await projectDetails();
      showCreateSpaceStatus(`${label} selected.`);
    } catch (error: unknown) {
      showCreateSpaceStatus(freshProject
        ? `${freshProject.name} (${freshProject.key}) selected. Work-item types unavailable.`
        : "");
      if (freshProject) options(issueType, [], "Work-item types unavailable");
      throw error;
    }
  }, "", () => project, true);
});
project.addEventListener("change", () => {
  showCreateSpaceStatus("");
  dirty = true;
  clearSelfTest();
  void action(async () => {
    await projectDetails();
    status.textContent = "";
  }, "Loading work-item types…");
});
function validSettingsDraft(): boolean {
  return form.reportValidity() && !!project.value && !!issueType.value;
}
function validWorkflowDraft(): boolean {
  return form.reportValidity() && !!project.value;
}
function settingsDraft() {
  const issueTypeId = issueType.value;
  if (!issueTypeId) throw new Error("Choose a work-item type before continuing.");
  return {
    projectId: project.value,
    issueTypeId,
    linkTypeId: linkType.value,
    policy: policy.value,
    writeBack: writeBack.value,
    releaseStatus: releaseStatus.value,
    ...optionalSettings(),
  };
}
async function preflightWorkflow(): Promise<string> {
  status.textContent = "Checking the release workflow…";
  const result = await request("preflightWorkflow", settingsDraft());
  if (result.compatible !== true) throw new Error(result.message);
  return result.message;
}
checkWorkflow.addEventListener("click", () => {
  if (!validSettingsDraft()) return;
  void action(async () => {
    status.textContent = await preflightWorkflow();
  }, "Checking the release workflow…", () => checkWorkflow, false, () => validWorkflowDraft() || !issueType.value);
});
async function save(): Promise<string> {
  clearSelfTest();
  const result = await request("saveSettings", {
    settingsVersion: state?.settingsVersion,
    ...settingsDraft(),
  });
  dirty = false;
  await load(true);
  return result.message;
}
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!validSettingsDraft()) return;
  void action(async () => {
    status.textContent = await save();
  }, "Saving settings…", () => openInvestigation.hidden ? create : openInvestigation,
  false, () => form.reportValidity() || !issueType.value);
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
        result = await request(name, payload);
        status.textContent = result.message;
        if (!result.done) {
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
sampleChoice.addEventListener("change", () => {
  status.textContent = "";
  problem.hidden = true;
  clearSelfTest();
  controls();
});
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
    "Checking the release workflow and creating the sample lab…",
    () => openInvestigation.hidden ? openFailure : openInvestigation,
  );
});
confirmation.addEventListener("input", () => controls());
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
    const verified = setupVerified;
    const rail = railStates.map((step) => step.textContent);
    const receipt = gateProtection.textContent;
    const settingsVersion = state?.settingsVersion;
    const generation = state?.sample.generation;
    const failureKey = state?.failure?.key;
    clearSelfTestResults();
    let result: { counts: Record<string, number>; policy: string; hash: string } | undefined;
    let failure: unknown;
    try {
      result = await request("runLookBack");
    } catch (error: unknown) {
      failure = error instanceof PlatformReplyError
        ? new Error("Forge did not confirm the sample look-back. Choose Retry to run it again.")
        : error;
    }
    try {
      await load(true);
    } catch (error: unknown) {
      state = undefined;
      element("sample-state").textContent =
        "Sample progress could not be read. Choose Retry to reload setup.";
      throw error;
    }
    if (
      state &&
      state.settingsVersion === settingsVersion &&
      state.sample.generation === generation &&
      state.failure?.key === failureKey &&
      evidenceReady(state.sample) &&
      !state.sample.optionalSetup
    ) {
      setupVerified = verified;
      railStates.forEach((step, index) => {
        step.textContent = rail[index];
      });
      gateProtection.textContent = receipt;
      controls();
    }
    if (!result) throw failure;
    const output = element("look-back");
    output.textContent = `${result.counts["still conforms"]} still conform; ${result.counts["now fails"]} now fail; ${result.counts.indeterminate} indeterminate. Policy: ${result.policy}. Evidence hash: ${result.hash}.`;
    output.hidden = false;
    status.textContent = "Sample look-back saved.";
  }, "Running sample look-back…", () => {
    const output = element("look-back");
    return output.hidden ? retry : output;
  });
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
    const result = await request("installReleaseGate");
    status.textContent = result.message;
  }, "Checking the release workflow and installing the release gate…");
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
    const result = await request(
      "verifyReleaseGate",
      {
        generation,
        projectId: settings.projectId,
        issueTypeId: settings.issueTypeId,
        releaseStatus: settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
      },
    );
    gateProtection.textContent = result.message;
    setupVerified = result.verified;
    status.textContent = "";
  }, "Checking the held sample lot's release transition…");
});
prepare.addEventListener("click", () => {
  if (prepare.hidden || !validSettingsDraft()) return;
  let step = 0;
  let verifyAttempted = false;
  const begin = (index: number) => {
    step = index;
    railStates[index].textContent = "In progress";
  };
  void action(async () => {
    if (prepare.hidden) return;
    if (verifyAttempted) {
      await load(true);
      return;
    }
    clearSelfTest();
    controls();
    railRunning = true;
    let preflightPassed = false;
    try {
      begin(0);
      await preflightWorkflow();
      preflightPassed = true;
      if (dirty || project.value !== state?.settings?.projectId) await save();
      if (prepare.hidden) return;
      railStates[0].textContent = "Done";
      begin(1);
      if (!state) throw new Error("Lab settings have not loaded. Choose Retry to load them.");
      const { count, creating, resetting, resetRequired, id, operation, generation, optionalSetup } = state.sample;
      if (resetting || resetRequired || ((count || creating) && id !== "mass-v3"))
        throw new Error(
          "Guided setup needs the mass-v3 sample. Use Reset sample lab to remove the current sample, then run guided setup again.",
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
          "The mass-v3 sample is not complete. Review Sample lab, then run guided setup again.",
        );
      railStates[1].textContent = "Done";
      begin(2);
      const gate = await request("installReleaseGate");
      if (gate.installed !== true) {
        gateProtection.textContent = `Workflow protection is unverified. ${gate.message}`;
        throw new Error(gate.message);
      }
      railStates[2].textContent = "Done";
      begin(3);
      verifyAttempted = true;
      const result = await request(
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
      setupVerified = true;
      railStates[3].textContent = "Done";
      status.textContent = "Guided setup ready. Open the failed calibration to begin.";
    } catch (error: unknown) {
      railStates[step].textContent = !preflightPassed && error instanceof Error
        ? `Stopped: ${error.message}`
        : "Stopped";
      throw error;
    } finally {
      railRunning = false;
    }
  }, "Running guided setup…", () => (setupVerified && !openFailure.hidden ? openFailure : prepare),
  false, () => verifyAttempted || (!prepare.hidden && (validWorkflowDraft() || !issueType.value)));
});
selfTest.addEventListener("click", () => {
  void action(async () => {
    clearSelfTest();
    const previous = state;
    const result = await request("selfTest");
    if (previous) {
      try {
        await load(true);
      } catch (error: unknown) {
        state = undefined;
        element("sample-state").textContent =
          "Sample progress could not be read. Choose Retry to reload setup.";
        throw error;
      }
      const current = state;
      if (!current || current.sample.generation !== previous.sample.generation) {
        status.textContent = "The sample changed. Review the current setup and run Self-test again.";
        return;
      }
      if (current.settingsVersion !== previous.settingsVersion) {
        status.textContent = "Settings changed. Review the current setup and run Self-test again.";
        return;
      }
    }
    for (const check of [result.reference, ...result.checks]) {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = `${check.name}: ${check.ok ? "passed" : "needs attention"}`;
      const message = document.createElement("p");
      message.textContent = prepare.hidden && check === result.reference && check.ok
        ? "Build reference matched."
        : check.message;
      item.append(name, message);
      selfTestResults.append(item);
    }
    const optional = await Promise.all(
      result.optional.map((check): OptionalCheck | Promise<OptionalCheck> =>
        check.name === "Teamwork Graph" ? graphProbe(check) : check,
      ),
    );
    for (const check of optional) {
      const text = prepare.hidden
        ? check.message.replace("Run guided setup (install) again", "Use Install release gate")
        : check.message;
      if (check.name === "Workflow protection") {
        gateProtection.textContent = text;
        setupVerified =
          check.ok && check.checked !== false && result.ok && result.sampleReady &&
          !!state?.settingsVersion && state.sample.id === "mass-v3" &&
          !!state.sample.generation && !state.sample.optionalSetup && evidenceReady(state.sample);
      }
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = `${check.name}: ${check.checked === false ? "not checked" : check.inconclusive ? "not confirmed" : check.ok ? "ready" : "needs attention"}`;
      const message = document.createElement("p");
      message.textContent = text;
      item.append(name, message);
      optionalResults.append(item);
    }
    optionalChecks.hidden = !optional.length;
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

const PREVIEW_NOTICE =
  "Preview only: fictional sample data computed in memory. It is not held in Jira and does not enforce release.";
const CORRECTION_NOTICE =
  "Preview only: fictional sample data computed in memory. The correction is applied in memory only; nothing is saved, held or released in Jira.";

const OUTCOME_LABELS: [keyof LookBackReport["counts"], string, boolean][] = [
  ["still conforms", "Still conforms", true],
  ["now fails", "Now fails", true],
  ["indeterminate", "Indeterminate", true],
  ["not made worse", "Not made worse", false],
  ["not accepted at release", "Not accepted at release", false],
];

const customerList = (report: LookBackReport) =>
  report.customers.map((group) => group.customer).join(", ") || "None";

const reviewCount = (report: LookBackReport, lot?: string) =>
  report.results.filter(
    (row) => needsReview(row) && (lot === undefined || row.lot === lot),
  ).length;

const failCount = (report: LookBackReport, lot: string) =>
  report.results.filter(
    (row) => row.lot === lot && row.overall === "now fails",
  ).length;

const countsText = (report: LookBackReport) =>
  OUTCOME_LABELS.filter(([verdict]) => report.counts[verdict] > 0)
    .map(([verdict]) => `${report.counts[verdict]} ${verdict}`)
    .join(", ");

interface ComparisonLine {
  label: string;
  before: string;
  after: string;
}

function comparisonLines(
  before: LookBackReport,
  after: LookBackReport,
): ComparisonLine[] {
  const lines: ComparisonLine[] = [];
  const add = (label: string, left: string | number, right: string | number) =>
    lines.push({ label, before: String(left), after: String(right) });
  for (const [verdict, label, always] of OUTCOME_LABELS)
    if (always || before.counts[verdict] || after.counts[verdict])
      add(label, before.counts[verdict], after.counts[verdict]);
  add("In scope", before.results.length, after.results.length);
  add("Requiring review", reviewCount(before), reviewCount(after));
  add(
    "Shipped customers needing review",
    customerList(before),
    customerList(after),
  );
  for (const { lot } of before.lots) {
    const recorded = before.results.find((row) => row.lot === lot);
    add(`${lot} now fails`, failCount(before, lot), failCount(after, lot));
    add(
      `${lot} requiring review (${recorded?.shipped ? "shipped" : "unshipped"})`,
      reviewCount(before, lot),
      reviewCount(after, lot),
    );
  }
  add("Evidence hash", before.hash, after.hash);
  return lines;
}

function correctionLines(
  before: LookBackReport,
  after: LookBackReport,
): string[] {
  const lines: string[] = [];
  const unchanged = OUTCOME_LABELS.every(
    ([verdict]) => before.counts[verdict] === after.counts[verdict],
  );
  const totals = unchanged
    ? `Verdict totals are unchanged: ${countsText(after)}`
    : `Verdict totals change from ${countsText(before)} to ${countsText(after)}`;
  const review = [reviewCount(before), reviewCount(after)] as const;
  lines.push(
    review[0] === review[1]
      ? `${totals}; ${review[1]} ${review[1] === 1 ? "result needs" : "results need"} review.`
      : `${totals}; results needing review ${review[0]} → ${review[1]}.`,
  );
  lines.push(
    reviewChange({
      saved: before.customers.map((group) => group.customer),
      proposed: after.customers.map((group) => group.customer),
    }).line,
  );
  for (const { lot } of before.lots) {
    const fails = [failCount(before, lot), failCount(after, lot)] as const;
    const flagged = [reviewCount(before, lot), reviewCount(after, lot)] as const;
    if (fails[0] === fails[1] && flagged[0] === flagged[1]) continue;
    const subject =
      fails[1] === fails[0] + 1
        ? `${lot} gains a failure`
        : fails[1] === fails[0] - 1
          ? `${lot} loses a failure`
          : lot;
    const parts = [
      fails[0] !== fails[1] ? `now fails ${fails[0]} → ${fails[1]}` : undefined,
      flagged[0] !== flagged[1]
        ? `requiring review ${flagged[0]} → ${flagged[1]}`
        : undefined,
    ].filter((part): part is string => part !== undefined);
    lines.push(`${subject}: ${parts.join(", ")}.`);
  }
  if (lines.length === 2) lines.push("Lot failure and review counts are unchanged.");
  return lines;
}

function comparisonTable(
  before: LookBackReport,
  after: LookBackReport,
  exchange: [string, string],
): HTMLElement[] {
  const tableWrap = document.createElement("div");
  tableWrap.className = "table-scroll";
  const table = document.createElement("table");
  table.id = "preview-correction-table";
  table.className = "lots-table comparison-table";
  const caption = document.createElement("caption");
  caption.textContent = `Before and after the fictional exchange ${exchange.join(" ↔ ")}`;
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of ["Consequence", "Before the exchange", "After the exchange"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    headRow.append(cell);
  }
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const line of comparisonLines(before, after)) {
    const changed = line.before !== line.after;
    const row = document.createElement("tr");
    if (changed) row.className = "changed";
    const term = document.createElement("th");
    term.scope = "row";
    term.textContent = line.label;
    if (!changed && line.label === "Shipped customers needing review")
      term.append(" (unchanged)");
    if (changed) {
      const marker = document.createElement("span");
      marker.className = "change-marker";
      marker.textContent = " (changed)";
      term.append(marker);
    }
    row.append(term);
    for (const value of [line.before, line.after]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      if (line.label === "Evidence hash") cell.className = "hash";
      row.append(cell);
    }
    body.append(row);
  }
  table.append(caption, head, body);
  tableWrap.append(table);
  const changesHeading = document.createElement("h4");
  changesHeading.id = "preview-changes-heading";
  changesHeading.textContent = "What changes";
  const summary = document.createElement("ul");
  summary.id = "preview-correction-summary";
  summary.setAttribute("aria-labelledby", "preview-changes-heading");
  for (const sentence of correctionLines(before, after)) {
    const item = document.createElement("li");
    item.textContent = sentence;
    summary.append(item);
  }
  return [changesHeading, summary, tableWrap];
}

function exchangeHelp(exchange: [string, string]): string {
  return `Fictional preview: runs the ${exchange.join(" ↔ ")} reading exchange on the in-memory sample and shows before and after side by side. It does not hold or release anything in Jira.`;
}

function samePreviewSource(before: LookBackReport, after: LookBackReport): boolean {
  return before.failure.instrumentId === after.failure.instrumentId &&
    before.failure.at === after.failure.at &&
    before.policy === after.policy &&
    before.calculationSemanticsVersion === after.calculationSemanticsVersion;
}

function matchesExchange(
  before: LookBackReport,
  correction: InvestigationPreview["correction"],
  [left, right]: [string, string],
): boolean {
  const { report: after, exchange } = correction;
  if (exchange[0] !== left || exchange[1] !== right ||
    !samePreviewSource(before, after) || after.hash === before.hash ||
    before.results.length !== after.results.length) return false;

  const values = new Map(before.results.map(({ measurementId, value }) => [measurementId, value]));
  const first = values.get(left);
  const second = values.get(right);
  if (first === undefined || second === undefined || values.size !== before.results.length) return false;
  values.set(left, second);
  values.set(right, first);
  return after.results.every(({ measurementId, value }) =>
    values.get(measurementId) === value && values.delete(measurementId),
  );
}

async function requestCanonicalPreview(): Promise<InvestigationPreview> {
  const preview = await request("previewInvestigation");
  if (!matchesExchange(preview.report, preview.correction, ["GP-BAL01-03", "GP-BAL01-20"]))
    throw new Error("The preview did not match the default example. Choose Retry to run it again.");
  return preview;
}

function exchangeChooser(
  preview: InvestigationPreview,
  help: HTMLElement,
  evidence: HTMLDetailsElement,
): DocumentFragment {
  const { report, correction: canonical } = preview;
  const template = element<HTMLTemplateElement>("preview-exchange-template");
  const content = template.content.cloneNode(true) as DocumentFragment;
  const chooser = content.querySelector("details")!;
  const [first, second] = chooser.querySelectorAll("select");
  const recalculate = chooser.querySelector<HTMLButtonElement>("#preview-exchange-recalculate")!;
  const reset = chooser.querySelector<HTMLButtonElement>("#preview-exchange-reset")!;
  const feedback = chooser.querySelector('[role="status"]')!;
  const error = chooser.querySelector('[role="alert"]')!;
  const readings = report.results
    .filter((row) => row.instrumentId === "BAL-01")
    .map((row) => ({
      id: row.measurementId,
      lot: row.lot,
      name: `${row.measurementId} · ${number(row.value)} ${row.unit} · ${row.lot}`,
    }));
  const afterHash = document.createElement("p");
  afterHash.className = "hash";
  let comparison: HTMLElement[] = [];
  let sequence = 0;

  options(first, readings, "Choose first reading");
  function partners() {
    const current = second.value;
    const lot = readings.find((row) => row.id === first.value)?.lot;
    options(
      second,
      lot ? readings.filter((row) => row.lot !== lot) : [],
      "Choose a reading from another lot",
    );
    if (Array.from(second.options).some((option) => option.value === current))
      second.value = current;
    second.disabled = !lot;
  }

  function clearComparison() {
    sequence += 1;
    for (const node of comparison) node.remove();
    comparison = [];
    afterHash.remove();
    feedback.textContent = "";
    error.textContent = "";
    help.textContent = "Fictional preview: compares the original sample with a reading exchange in memory.";
    recalculate.disabled = !first.value || !second.value;
  }

  function showComparison(correction: InvestigationPreview["correction"]) {
    comparison = comparisonTable(report, correction.report, correction.exchange);
    chooser.after(...comparison);
    afterHash.textContent = `Evidence hash after the exchange: ${correction.report.hash}`;
    evidence.append(afterHash);
    help.textContent = exchangeHelp(correction.exchange);
  }

  function selectPair(firstId: string, secondId: string) {
    first.value = firstId;
    partners();
    second.value = secondId;
    clearComparison();
  }

  function restoreCanonical() {
    selectPair(...canonical.exchange);
    showComparison(canonical);
  }

  for (const shortcut of chooser.querySelectorAll<HTMLButtonElement>("button[data-partner]")) {
    shortcut.addEventListener("click", () => {
      selectPair("GP-BAL01-03", shortcut.dataset.partner!);
      feedback.textContent = "Readings selected. Recalculate exchange to see the result.";
    });
  }

  first.addEventListener("change", () => {
    partners();
    clearComparison();
  });
  second.addEventListener("change", clearComparison);
  reset.addEventListener("click", () => {
    restoreCanonical();
    feedback.textContent = "Default example restored.";
  });
  recalculate.addEventListener("click", async () => {
    if (!chooser.isConnected || prepare.hidden || !first.value || !second.value) return;
    const exchange: [string, string] = [first.value, second.value];
    clearComparison();
    const requested = sequence;
    const current = () => requested === sequence && chooser.isConnected && !prepare.hidden;
    const payload = { exchange };
    feedback.textContent = "Recalculating the exchange in memory…";
    try {
      const result = await request("previewInvestigation", payload);
      if (!current()) return;
      if (
        result.report.hash !== report.hash ||
        !samePreviewSource(report, result.report) ||
        !matchesExchange(report, result.correction, exchange)
      )
        throw new Error("The returned exchange did not match this preview. Recalculate the selected exchange.");
      showComparison(result.correction);
      feedback.textContent = `Exchange ready: ${exchange.join(" ↔ ")}.`;
    } catch (reason) {
      if (!current()) return;
      feedback.textContent = "";
      error.textContent = reason instanceof Error ? reason.message : replyError("previewInvestigation", payload).message;
    }
  });

  restoreCanonical();
  return content;
}

let shownPreview: InvestigationPreview | undefined;
let previewCorrection = false;

function renderPreview(
  preview: InvestigationPreview,
  correction: boolean,
  refocus = false,
): void {
  shownPreview = preview;
  previewCorrection = correction;
  const { report } = preview;
  const review = report.results.filter(needsReview);
  const notice = document.createElement("p");
  notice.id = "preview-notice";
  notice.className = "preview-notice";
  notice.setAttribute("role", "note");
  notice.textContent = correction ? CORRECTION_NOTICE : PREVIEW_NOTICE;
  const heading = document.createElement("h3");
  heading.id = "preview-heading";
  heading.textContent = `Look-back: ${report.failure.instrumentId}`;
  const failure = document.createElement("p");
  failure.id = "preview-failure";
  failure.textContent = `Failed ${date(report.failure.at)} · as-found ${number(report.failure.asFound)} ± ${number(report.failure.asFoundU)} ${preview.unit} · k = ${number(report.failure.k ?? 2)}`;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.id = "preview-correction-toggle";
  toggle.setAttribute("aria-pressed", String(correction));
  toggle.setAttribute("aria-describedby", "preview-correction-help");
  toggle.textContent = "Try the correction";
  toggle.addEventListener("click", () => {
    if (!shownPreview) return;
    const next = !previewCorrection;
    renderPreview(shownPreview, next, true);
    status.textContent = next
      ? "Correction preview on: the fictional exchange is applied in memory only. Nothing is held or released in Jira."
      : "Correction preview off: showing the fictional sample look-back before the exchange. Nothing is held or released in Jira.";
  });
  const toggleActions = document.createElement("div");
  toggleActions.className = "actions preview-actions";
  toggleActions.append(toggle);
  const help = document.createElement("p");
  help.id = "preview-correction-help";
  help.className = "subtle";
  help.textContent = exchangeHelp(preview.correction.exchange);
  const detail: Node[] = [];
  if (!correction) {
    const figures = document.createElement("p");
    figures.id = "preview-figures";
    figures.className = "verdict-counts";
    const summary = document.createElement("span");
    summary.textContent = `${preview.measurements} measurements, ${report.results.length} in scope, ${review.length} requiring review. `;
    const policy = document.createElement("span");
    policy.className = "saved-policy";
    policy.textContent = `${ONSETS[report.policy]} policy (sample default): `;
    const counts = document.createElement("span");
    const verdicts = [
      "still conforms",
      "now fails",
      "indeterminate",
      "not made worse",
      "not accepted at release",
    ] as const;
    counts.textContent =
      verdicts
        .filter((verdict) => report.counts[verdict] > 0)
        .map((verdict) => `${report.counts[verdict]} ${verdict}`)
        .join(", ") + ".";
    figures.append(summary, policy, counts);
    const outcome = document.createElement("p");
    outcome.id = "preview-consequence";
    outcome.className = "consequence";
    outcome.textContent = consequence(report);
    const tableWrap = document.createElement("div");
    tableWrap.className = "table-scroll";
    const table = document.createElement("table");
    table.id = "preview-lots";
    table.className = "lots-table";
    const caption = document.createElement("caption");
    caption.textContent = "Lots and customers";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const label of [
      "Lot",
      "Customer",
      "Shipment",
      "Measurements",
      "Verdict",
      "Requiring review",
    ]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      headRow.append(cell);
    }
    head.append(headRow);
    const body = document.createElement("tbody");
    for (const lot of report.lots) {
      const recorded = report.results.find((row) => row.lot === lot.lot);
      const row = document.createElement("tr");
      const lotCell = document.createElement("th");
      lotCell.scope = "row";
      lotCell.textContent = lot.lot;
      row.append(lotCell);
      for (const value of [
        recorded?.customer ?? "Customer not recorded",
        recorded?.shipped ? "Shipped" : "Unshipped",
        String(lot.measurements),
        lot.verdict,
        String(review.filter((entry) => entry.lot === lot.lot).length),
      ]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      body.append(row);
    }
    table.append(caption, head, body);
    tableWrap.append(table);
    detail.push(figures, outcome, tableWrap);
  }
  const nextStep = document.createElement("p");
  nextStep.id = "preview-next-step";
  const lead = document.createElement("strong");
  lead.textContent = "Next step: run real setup. ";
  nextStep.append(
    lead,
    "Choose a software space, then choose Run guided setup on this page; it saves settings itself. If the release workflow check refused, fix that first: choose Check release workflow for its workflow guidance. Real setup creates the sample in Jira, holds the flagged lot and installs the release gate so Jira refuses release until a second person approves.",
  );
  const evidence = document.createElement("details");
  evidence.id = "preview-evidence";
  const evidenceSummary = document.createElement("summary");
  evidenceSummary.textContent = "Evidence and assumptions";
  const assumptionList = document.createElement("ul");
  for (const assumption of report.assumptions) {
    const item = document.createElement("li");
    item.textContent = assumption;
    assumptionList.append(item);
  }
  const originalHash = document.createElement("p");
  originalHash.className = "hash";
  const hashLabel = correction ? "Evidence hash before the exchange" : "Evidence hash";
  originalHash.textContent = `${hashLabel}: ${report.hash}`;
  evidence.append(evidenceSummary, assumptionList, originalHash);
  if (correction) detail.push(exchangeChooser(preview, help, evidence));
  previewReport.replaceChildren(
    notice,
    heading,
    failure,
    toggleActions,
    help,
    ...detail,
    nextStep,
    evidence,
  );
  previewReport.hidden = false;
  if (refocus) toggle.focus();
}

previewButton.addEventListener("click", () => {
  if (prepare.hidden) return;
  void action(async () => {
    if (prepare.hidden) return;
    const preview = await requestCanonicalPreview();
    renderPreview(preview, false);
    status.textContent =
      "Preview ready: fictional sample data computed in memory, with no Jira or SQL writes. Run real setup to hold lots in Jira and enforce release.";
  }, "Computing the sample look-back in memory…", () => previewButton);
});

previewCorrectionButton.addEventListener("click", () => {
  if (prepare.hidden) return;
  void action(async () => {
    if (prepare.hidden) return;
    const preview = shownPreview ?? (await requestCanonicalPreview());
    renderPreview(preview, true);
    status.textContent =
      "Correction preview on: the fictional exchange is applied in memory only. Nothing is held or released in Jira.";
  }, "Computing the fictional correction preview in memory…", () => previewCorrectionButton);
});

void view.theme.enable().catch(() => {
  document.documentElement.dataset.colorMode = window.matchMedia(
    "(prefers-color-scheme: dark)",
  ).matches
    ? "dark"
    : "light";
});
void action(load, "Loading lab settings…");
