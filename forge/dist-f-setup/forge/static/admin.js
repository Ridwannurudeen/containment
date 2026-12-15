import { invoke, router, view } from "@forge/bridge";
import { THERMAL_SAMPLE_NAME } from "../../shared/sample-lab.js";
import { LEGACY_RELEASE_STATUS } from "../src/records.js";
class StoragePendingError extends Error {
}
function element(id) {
    const found = document.getElementById(id);
    if (!found)
        throw new Error(`Missing admin control ${id}`);
    return found;
}
const root = element("admin");
const form = element("settings-form");
const fields = element("settings-fields");
const project = element("project");
const issueType = element("issue-type");
const linkType = element("link-type");
const policy = element("policy");
const writeBack = element("write-back");
const releaseStatus = element("release-status");
const installGate = element("install-gate");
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
const sampleChoice = element("sample-choice");
const create = element("create");
const run = element("run");
const reset = element("reset");
const confirmation = element("confirmation");
const status = element("status");
const problem = element("problem");
const errorText = element("error");
const retry = element("retry");
const sampleLab = element("sample-lab");
const openInvestigation = element("open-investigation");
const openFailure = element("open-failure");
const selfTest = element("self-test");
const selfTestResults = element("self-test-results");
const optionalChecks = element("optional-checks");
const optionalResults = element("optional-results");
let state;
let busy = false;
let dirty = false;
let retryAction;
let projectRequest = 0;
function evidenceReady(sample) {
    return !sample.resetting && !sample.resetRequired && sample.ready;
}
function investigationProject() {
    const projectId = state?.settings?.projectId;
    return state?.projects.find(({ id }) => id === projectId)?.key;
}
async function request(name, payload) {
    const response = await invoke(name, payload);
    const reply = "body" in response ? response.body : response;
    if (!reply.ok) {
        if (reply.pending === "storage")
            throw new StoragePendingError(reply.error);
        throw new Error(reply.error);
    }
    return reply.value;
}
function controls() {
    const sampleStarted = !!state?.sample.count ||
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
function preferred(values, name) {
    return (values.find((entry) => entry.name.toLowerCase() === name.toLowerCase()) ??
        values[0])?.id;
}
function options(select, values, prompt) {
    select.replaceChildren(new Option(prompt, ""), ...values.map((entry) => new Option(entry.name, entry.id)));
}
async function projectDetails(selected = "") {
    const sequence = ++projectRequest;
    const selectedProject = project.value;
    options(issueType, [], selectedProject ? "Loading work-item types…" : "Choose a space first");
    controls();
    if (!selectedProject)
        return;
    const result = await request("projectDetails", { projectId: selectedProject });
    if (sequence !== projectRequest || project.value !== selectedProject)
        return;
    options(issueType, result.issueTypes, result.issueTypes.length
        ? "Choose a work-item type"
        : "No available work-item types");
    issueType.value = selected || (preferred(result.issueTypes, "Task") ?? "");
    controls();
}
function sampleState() {
    if (!state)
        return;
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
    if (ready && sampleLab.previousElementSibling === form)
        form.before(sampleLab);
    if (!ready && form.previousElementSibling === sampleLab)
        form.after(sampleLab);
}
function clearSelfTest() {
    gateProtection.textContent =
        "Run Self-test to check workflow protection and any recorded Jira refusal.";
    selfTestResults.hidden = true;
    selfTestResults.replaceChildren();
    optionalChecks.hidden = true;
    optionalResults.hidden = true;
    optionalResults.replaceChildren();
}
async function load(preserve = false) {
    clearSelfTest();
    let next;
    try {
        next = await request("bootstrap");
    }
    catch (error) {
        if (preserve || !(error instanceof StoragePendingError))
            throw error;
        status.textContent = error.message;
        let lastProgress = error.message;
        let unchanged = 0;
        for (;;) {
            await new Promise((resolve) => window.setTimeout(resolve, 3000));
            try {
                await request("prepareStorage");
                break;
            }
            catch (error) {
                if (!(error instanceof StoragePendingError))
                    throw error;
                status.textContent = error.message;
                unchanged = error.message === lastProgress ? unchanged + 1 : 0;
                lastProgress = error.message;
                if (unchanged === 3)
                    throw error;
            }
        }
        return load(preserve);
    }
    element("storage-note").hidden = next.recordsMode !== "forge-storage";
    if (!preserve ||
        JSON.stringify(next.settings) !== JSON.stringify(state?.settings)) {
        options(project, next.projects.map((entry) => ({
            id: entry.id,
            name: `${entry.name} (${entry.key})`,
        })), next.projects.length
            ? "Choose a software space"
            : "No software spaces available");
        options(linkType, next.linkTypes, next.linkTypes.length
            ? "Choose an existing link type"
            : "No work-item link types available");
        if (next.settings) {
            project.value = next.settings.projectId;
            linkType.value = next.settings.linkTypeId;
            policy.value = next.settings.policy;
            writeBack.value = next.settings.writeBack;
            releaseStatus.value =
                next.settings.releaseStatus ?? LEGACY_RELEASE_STATUS;
        }
        else {
            project.value = "";
            linkType.value = preferred(next.linkTypes, "Relates") ?? "";
        }
        await projectDetails(next.settings?.issueTypeId);
        dirty = false;
    }
    if (state?.sample.generation !== next.sample.generation ||
        state?.sample.resetOperation !== next.sample.resetOperation)
        confirmation.value = "";
    state = next;
    sampleChoice.replaceChildren(...next.samples.map((entry) => new Option(entry.id === next.defaultSample
        ? `${entry.name} (recommended)`
        : entry.name, entry.id)));
    sampleChoice.value = next.sample.id ?? next.defaultSample;
    sampleState();
    status.textContent = "";
    if (!preserve &&
        next.sample.operation &&
        !next.sample.resetting &&
        sampleChoice.value)
        await progress("createSample", {
            operation: next.sample.operation,
            ...(next.sample.id === "mass-v3" ? { pauseAfterEvidence: true } : {}),
        })();
}
async function action(work, pending, focus) {
    if (busy)
        return;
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
    }
    catch (error) {
        errorText.textContent =
            error instanceof Error
                ? error.message
                : "The action failed. Retry the action.";
        status.textContent = "";
        problem.hidden = false;
        retryAction = () => action(work, pending, focus);
        errorText.setAttribute("tabindex", "-1");
        errorText.focus();
    }
    finally {
        if (!state) {
            problem.hidden = false;
            retryAction = () => action(load, "Loading lab settings…");
        }
        busy = false;
        controls();
        if (problem.hidden)
            focus?.().focus();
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
    if (!form.reportValidity())
        return;
    void action(async () => {
        clearSelfTest();
        const result = await request("saveSettings", {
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
    }, "Saving settings…", () => openInvestigation.hidden ? create : openInvestigation);
});
function progress(name, payload) {
    let reloadOnRetry = false;
    const pauseAfterEvidence = payload.pauseAfterEvidence === true;
    const optionalSetup = payload.optionalSetup === true;
    return async () => {
        if (reloadOnRetry)
            return load(true);
        clearSelfTest();
        let result;
        try {
            do {
                result = await request(name, payload);
                status.textContent = result.message;
                if (!result.done) {
                    if (!result.operation)
                        throw new Error("Sample progress could not be verified. Reload to resume setup.");
                    payload = { operation: result.operation };
                    if (pauseAfterEvidence)
                        payload.pauseAfterEvidence = true;
                    if (optionalSetup)
                        payload.optionalSetup = true;
                }
            } while (!result.done);
        }
        catch (error) {
            // Refresh ambiguous starts and require a new confirmation after Reset errors.
            reloadOnRetry = name === "resetSample" || !payload.operation;
            if (name === "resetSample")
                confirmation.value = "";
            try {
                await load(true);
            }
            catch {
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
            element("reset-panel").open = false;
            element("look-back").hidden = true;
        }
        status.textContent = result.message;
    };
}
create.addEventListener("click", () => {
    if (!state?.settings ||
        project.value !== state.settings.projectId ||
        !sampleChoice.value)
        return;
    const { operation, generation, optionalSetup } = state.sample;
    const sample = sampleChoice.value;
    const payload = optionalSetup && generation
        ? { operation: generation, optionalSetup }
        : operation
            ? { operation }
            : { sample, projectId: project.value };
    if (sample === "mass-v3" && !evidenceReady(state.sample))
        payload.pauseAfterEvidence = true;
    void action(progress("createSample", payload), "Creating sample lab…", () => openInvestigation.hidden ? openFailure : openInvestigation);
});
confirmation.addEventListener("input", controls);
reset.addEventListener("click", () => {
    if (!state || confirmation.value !== "RESET")
        return;
    const { generation, resetOperation } = state.sample;
    const payload = resetOperation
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
        const result = await request("runLookBack");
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
        const result = await request("installReleaseGate");
        status.textContent = result.message;
    }, "Installing release gate…");
});
verifyGate.addEventListener("click", () => {
    const settings = state?.settings;
    const generation = state?.sample.generation;
    if (verifyGate.disabled || !settings || !generation)
        return;
    let attempted = false;
    void action(async () => {
        if (attempted) {
            await load(true);
            return;
        }
        attempted = true;
        clearSelfTest();
        const result = await request("verifyReleaseGate", {
            generation,
            projectId: settings.projectId,
            issueTypeId: settings.issueTypeId,
            releaseStatus: settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
        });
        gateProtection.textContent = result.message;
        status.textContent = "";
    }, "Checking the held sample lot's release transition…");
});
selfTest.addEventListener("click", () => {
    void action(async () => {
        clearSelfTest();
        const result = await request("selfTest");
        if (state) {
            const generation = state.sample.generation;
            try {
                await load(true);
            }
            catch (error) {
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
    document.documentElement.dataset.colorMode = window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
});
void action(load, "Loading lab settings…");
