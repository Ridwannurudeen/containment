import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { JiraError, type JiraTransport } from "./jira.ts";
import { releaseStatusesOf } from "./records.ts";

type JsonObject = Record<string, unknown>;

export interface WorkflowSetupInput {
  projectId: string;
  issueTypeId: string;
  releaseStatus: string;
  additionalReleaseStatuses?: string[];
  appId: string;
  environmentId: string;
  moduleKey: string;
}

export interface WorkflowSetupResult {
  installed: boolean;
  transitionCount: number;
  message: string;
  workflowId?: string;
  coverage?: {
    id: string;
    transitions: { id: string; statusId: string }[];
  };
}

export interface WorkflowPreflight {
  /** Whether sample setup can proceed. Automatic gate installation is checked separately. */
  compatible: boolean;
  message: string;
}

interface InstallationPlan {
  kind: "update";
  workflowId: string;
  workflow: JsonObject;
  read: JsonObject;
  selection: { projectAndIssueTypes: { projectId: string; issueTypeId: string }[] };
  statuses: JsonObject[];
  releaseStatuses: string[];
  targets: JsonObject[];
  extension: string;
  ruleKey: string;
  sharedMessage: string;
  message: string;
}

type InstallationCheck =
  | InstallationPlan
  | { kind: "installed"; workflowId: string; transitionCount: number; message: string }
  | { kind: "blocked" | "install-only"; workflowId?: string; message: string };

export interface ReleaseObservation {
  transitionId: string;
  transition: string;
  status: string;
  checkedAt: string;
}

class WorkflowResponseError extends Error {}

const configuredMessage = (count: number) =>
  `Validator configured on all ${count} release transition${count === 1 ? "" : "s"}. A recorded Jira refusal is required to verify workflow protection.`;

function object(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new WorkflowResponseError(
      "Jira returned an invalid workflow response. Open the workflow editor to configure the release gate manually.",
    );
  return value as JsonObject;
}

function objects(value: unknown): JsonObject[] {
  if (!Array.isArray(value))
    throw new WorkflowResponseError(
      "Jira returned an invalid workflow response. Open the workflow editor to configure the release gate manually.",
    );
  return value.map(object);
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw new WorkflowResponseError(
      "Jira returned an invalid workflow response. Open the workflow editor to configure the release gate manually.",
    );
  return value;
}

function mutableStatus(status: JsonObject): JsonObject {
  const result: JsonObject = {
    id: text(status.id),
    name: text(status.name),
    statusCategory: text(status.statusCategory),
    statusReference: text(status.statusReference),
  };
  if (status.description !== undefined) result.description = status.description;
  return result;
}

function mutableWorkflow(workflow: JsonObject): JsonObject {
  const result: JsonObject = {};
  for (const key of [
    "id",
    "description",
    "startPointLayout",
    "loopedTransitionContainerLayout",
    "statuses",
    "transitions",
    "version",
  ]) {
    if (workflow[key] !== undefined) result[key] = workflow[key];
  }
  result.statuses = objects(workflow.statuses).map((status) => {
    const result = { ...status };
    delete result.deprecated;
    return result;
  });
  return result;
}

function releaseTransitions(
  workflow: JsonObject,
  statuses: JsonObject[],
  releaseStatuses: string[],
  requireIncoming = false,
): { targets: JsonObject[]; missing: string[] } | undefined {
  const releaseNames = releaseStatuses.map((status) => status.trim().toLowerCase());
  const reached = new Set<string>();
  const references = new Set(
    objects(workflow.statuses ?? []).map((status) => text(status.statusReference)),
  );
  const targets: JsonObject[] = [];
  for (const transition of objects(workflow.transitions)) {
    const reference = transition.toStatusReference;
    if (typeof reference !== "string" || !references.has(reference)) return;
    const [status, ...duplicates] = statuses.filter(
      (entry) => entry.statusReference === reference,
    );
    if (
      !status ||
      typeof status.id !== "string" || !status.id ||
      typeof status.name !== "string" || !status.name ||
      duplicates.some((entry) => entry.id !== status.id || entry.name !== status.name)
    )
      return;
    const name = status.name.trim().toLowerCase();
    if (releaseNames.includes(name)) {
      targets.push(transition);
      if (!requireIncoming || transition.type !== "DIRECTED" ||
          objects(transition.links ?? []).some(({ fromStatusReference }) =>
            typeof fromStatusReference === "string" && fromStatusReference !== reference && references.has(fromStatusReference)))
        reached.add(name);
    }
  }
  return {
    targets,
    missing: releaseStatuses.filter((status) => !reached.has(status.trim().toLowerCase())),
  };
}

const partialCoverage = (missing: string[]) =>
  `No transition reaches the configured release status${missing.length === 1 ? "" : "es"} ${missing.map((status) => `"${status.trim()}"`).join(", ")}. Every configured release status needs a guarded transition; choose existing statuses and check again.`;

const unresolvedDestinations =
  "Jira returned missing or conflicting destination status details. Open the workflow editor to verify every release transition, then retry.";

function gatePresent(transition: JsonObject, extension: string): boolean {
  return objects(transition.validators ?? []).some((rule) => {
    const parameters =
      rule.parameters === undefined ? {} : object(rule.parameters);
    return (
      rule.ruleKey === "forge:expression-validator" &&
      parameters.key === extension &&
      (parameters.disabled === undefined || parameters.disabled === "false")
    );
  });
}

function validateInput(input: WorkflowSetupInput): void {
  if (
    !/^\d+$/.test(input.projectId) ||
    !/^\d+$/.test(input.issueTypeId) ||
    !/^[A-Za-z0-9-]+$/.test(input.appId) ||
    !/^[A-Za-z0-9-]+$/.test(input.environmentId) ||
    !/^[A-Za-z0-9_-]+$/.test(input.moduleKey) ||
    input.releaseStatus.trim().length === 0 ||
    input.releaseStatus.length > 255 ||
    /[\u0000-\u001f]/.test(input.releaseStatus) ||
    (input.additionalReleaseStatuses ?? []).some((status) =>
      !status.trim() || status.length > 255 || /[\u0000-\u001f]/.test(status))
  )
    throw new Error("Invalid release-gate workflow configuration.");
}

export class WorkflowSetup {
  constructor(private readonly request: JiraTransport) {}

  async inspect(input: WorkflowSetupInput): Promise<WorkflowSetupResult> {
    validateInput(input);
    const read = object(
      await this.json("/rest/api/3/workflows", "POST", {
        projectAndIssueTypes: [
          { projectId: input.projectId, issueTypeId: input.issueTypeId },
        ],
      }),
    );
    const workflows = objects(read.workflows);
    if (workflows.length !== 1)
      return {
        installed: false,
        transitionCount: 0,
        message:
          "The configured work-item type does not identify one workflow. Open its workflow editor and verify the release gate manually.",
      };
    const workflow = workflows[0];
    const workflowId = text(workflow.id);
    if (workflow.taskId)
      return {
        installed: false,
        transitionCount: 0,
        workflowId,
        message:
          "A workflow update is pending. Wait for Jira to finish, then check the release gate again.",
      };
    const releaseStatuses = releaseStatusesOf(input);
    const found = releaseTransitions(
      workflow,
      objects(read.statuses ?? []),
      releaseStatuses,
      true,
    );
    if (!found)
      return {
        installed: false,
        transitionCount: 0,
        workflowId,
        message: unresolvedDestinations,
      };
    const { targets, missing } = found;
    const extension = `ari:cloud:ecosystem::extension/${input.appId}/${input.environmentId}/static/${input.moduleKey}`;
    const installed =
      targets.length > 0 &&
      missing.length === 0 &&
      targets.every((transition) => gatePresent(transition, extension));
    const result = { installed, transitionCount: targets.length, workflowId };
    if (!installed) {
      if (!targets.length && releaseStatuses.length === 1)
        return { ...result, message: "No transition reaches the configured release status. Choose the actual release status and check again." };
      if (missing.length) return { ...result, message: partialCoverage(missing) };
      const coverageMessage = `Checked all ${targets.length} release transitions. At least one is missing this installation's enabled release validator.`;
      if (workflow.isEditable !== true)
        return { ...result, message: `${coverageMessage} ${await this.readOnlyGuidance(workflowId, input.projectId)}` };
      const exclusive = await this.exclusiveProject(workflowId, input.projectId);
      return {
        ...result,
        message: exclusive
          ? `${coverageMessage} Install the validator or add it to every release transition in the workflow editor.`
          : `${coverageMessage} This workflow is shared or its exclusive use could not be established. A Jira administrator must copy it for this space or review and configure the shared workflow manually.`,
      };
    }
    const statuses = objects(read.statuses);
    const version = workflow.version === undefined ? undefined : object(workflow.version);
    const transitions = targets.map((transition) => ({
      id: text(transition.id),
      statusId: text(statuses.find(({ statusReference }) =>
        statusReference === transition.toStatusReference,
      )?.id),
    })).sort((a, b) => a.id.localeCompare(b.id));
    if (
      typeof version?.id !== "string" || !version.id ||
      !Number.isSafeInteger(version.versionNumber) || Number(version.versionNumber) < 0 ||
      new Set(transitions.map(({ id }) => id)).size !== transitions.length
    )
      return {
        ...result,
        message: `${configuredMessage(targets.length)} Jira did not return a unique, versioned transition inventory for a proof check.`,
      };
    return {
      ...result,
      message: configuredMessage(targets.length),
      coverage: {
        id: createHash("sha256").update(JSON.stringify([
          input.projectId, input.issueTypeId,
          releaseStatuses.length === 1
            ? releaseStatuses[0].toLowerCase()
            : releaseStatuses.map((status) => status.toLowerCase()),
          extension, workflowId, version.id, version.versionNumber, transitions,
        ])).digest("hex"),
        transitions,
      },
    };
  }

  async observeReleaseRefusal(
    input: WorkflowSetupInput,
    lotIssueId: string,
    coverage: NonNullable<WorkflowSetupResult["coverage"]>,
    beforePost: (transition: { id: string; name: string; statusId: string }) => Promise<string>,
  ): Promise<ReleaseObservation | string> {
    const issueSegment = encodeURIComponent(lotIssueId);
    const readStatus = async () => {
      const item = object(await this.json(
        `/rest/api/3/issue/${issueSegment}?fields=project,issuetype,status`, "GET",
      ));
      const fields = object(item.fields);
      if (
        item.id !== lotIssueId ||
        object(fields.project).id !== input.projectId ||
        object(fields.issuetype).id !== input.issueTypeId
      )
        throw new Error("The fictional lot no longer uses the configured space and work-item type.");
      const status = object(fields.status);
      return { id: text(status.id), name: text(status.name) };
    };
    const before = await readStatus();
    if (releaseStatusesOf(input).some((status) => status.toLowerCase() === before.name.trim().toLowerCase()))
      return "The fictional lot is already in the release status. Put it back on hold before checking protection.";
    const available = object(await this.json(`/rest/api/3/issue/${issueSegment}/transitions`, "GET"));
    const transition = objects(available.transitions).find(({ id, to }) =>
      coverage.transitions.some((entry) => entry.id === id && entry.statusId === object(to).id),
    );
    if (!transition)
      return "Jira offers no covered release transition from the fictional lot's current status. Check the workflow and your transition permission.";
    const transitionId = text(transition.id);
    const transitionName = text(transition.name);
    const statusId = text(object(transition.to).id);
    const expectedRefusal = await beforePost({ id: transitionId, name: transitionName, statusId });
    const response = await this.request(`/rest/api/3/issue/${issueSegment}/transitions`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ transition: { id: transitionId } }),
    });
    if (response.status === 408 || response.status >= 500)
      throw new Error("Jira did not acknowledge whether the release transition ran.");
    const after = await readStatus();
    if (after.id !== before.id || after.name !== before.name)
      return "The fictional lot's status changed. Inspect the work item's history and repair the release workflow before retrying.";
    if (response.ok)
      return "Jira accepted the fictional release transition. Inspect the work item's history and repair the release workflow before retrying.";
    if (response.status !== 400)
      return `Jira returned HTTP ${response.status}. The status is unchanged, but Jira did not confirm an As-Found validator refusal.`;
    const content = await response.text();
    let failure: JsonObject;
    try {
      failure = object(JSON.parse(content));
    } catch {
      return "The status is unchanged, but Jira did not return a readable validator refusal.";
    }
    if (!Array.isArray(failure.errorMessages) || !failure.errorMessages.includes(expectedRefusal))
      return "The status is unchanged, but Jira did not confirm an As-Found validator refusal.";
    return {
      transitionId,
      transition: transitionName,
      status: after.name,
      checkedAt: new Date().toISOString(),
    };
  }

  private async json(
    path: string,
    method: string,
    body?: unknown,
  ): Promise<unknown> {
    const response = await this.request(path, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new JiraError(
        response.status,
        response.status === 429 || response.status >= 500
          ? `Jira is busy (HTTP ${response.status}). Try again in a minute.`
          : `Jira workflow setup returned ${response.status}. Check the workflow permissions and app consent, then retry from a fresh workflow version or use the workflow editor.`,
      );
    return JSON.parse(await response.text()) as unknown;
  }

  private async exclusiveProject(
    workflowId: string,
    projectId: string,
  ): Promise<boolean | undefined> {
    const projects = new Set<string>();
    const tokens = new Set<string>();
    let nextPageToken: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ maxResults: "200" });
      if (nextPageToken !== undefined)
        query.set("nextPageToken", nextPageToken);
      const page = object(
        await this.json(
          `/rest/api/3/workflow/${encodeURIComponent(workflowId)}/projectUsages?${query}`,
          "GET",
        ),
      );
      if (page.workflowId !== workflowId)
        throw new WorkflowResponseError(
          "Jira returned an invalid workflow usage response: the workflow identity changed.",
        );
      const usage = object(page.projects);
      const values = objects(usage.values);
      for (const project of values) projects.add(text(project.id));
      if (usage.nextPageToken === undefined || usage.nextPageToken === null)
        break;
      const token = text(usage.nextPageToken);
      if (values.length === 0 || tokens.has(token))
        throw new WorkflowResponseError(
          "Jira returned an incomplete or repeated workflow usage page. Nothing was changed.",
        );
      tokens.add(token);
      nextPageToken = token;
    }
    return projects.size ? projects.size === 1 && projects.has(projectId) : undefined;
  }

  private async readOnlyGuidance(workflowId: string, projectId: string, requireUsage = false): Promise<string> {
    const exclusive = await this.exclusiveProject(workflowId, projectId).catch((error: unknown) => {
      if (requireUsage) throw error;
      return false;
    });
    const usage = exclusive
      ? ""
      : " The workflow is shared with another space or its exclusive use could not be established.";
    return `This workflow is read-only.${usage} Ask a Jira administrator to copy it to an editable workflow, associate the copy with the configured work-item type in this space, and add this installation's validator to every release transition.`;
  }

  private async prepareInstall(
    input: WorkflowSetupInput,
    preflight = false,
  ): Promise<InstallationCheck> {
    validateInput(input);
    const releaseStatuses = releaseStatusesOf(input);
    const destinations = releaseStatuses.map((status) => `"${status}"`).join(", ");
    const selection = {
      projectAndIssueTypes: [
        { projectId: input.projectId, issueTypeId: input.issueTypeId },
      ],
    };
    let workflowId: string | undefined;
    let workflowName: string | undefined;
    try {
      const read = object(await this.json("/rest/api/3/workflows", "POST", selection));
      const workflows = objects(read.workflows);
      if (workflows.length !== 1)
        return {
          kind: "blocked",
          message: `Jira did not identify one workflow for work-item type ${input.issueTypeId} in space ${input.projectId} (release destinations: ${destinations}). Check the workflow assigned to that work-item type in Jira.`,
        };
      const workflow = workflows[0];
      workflowId = text(workflow.id);
      workflowName = typeof workflow.name === "string" && workflow.name ? workflow.name : workflowId;
      return await this.readInstallation(input, {
        workflowId, workflow, read, selection, releaseStatuses, workflowName, destinations,
      }, preflight);
    } catch (error: unknown) {
      const label = workflowName ? `workflow "${workflowName}"` : "the configured workflow";
      const subject = `${label} (release destinations: ${destinations})`;
      if (error instanceof JiraError) {
        if (error.status === 401 || error.status === 403)
          return {
            kind: "blocked", workflowId,
            message: `Jira denied access to ${subject} (HTTP ${error.status}). Update the app's installation consent to grant workflow and project read permissions, then retry.`,
          };
        if (error.status === 429 || error.status >= 500)
          return {
            kind: "blocked", workflowId,
            message: `Jira is busy and could not check ${subject} (HTTP ${error.status}). Try again in a minute.`,
          };
      }
      if (!preflight) throw error;
      const detail =
        error instanceof WorkflowResponseError ? ` ${error.message}` : "";
      return {
        kind: "blocked", workflowId,
        message: `Jira returned no valid response for ${subject}. Retry the workflow check or open the workflow editor to review the release gate.${detail}`,
      };
    }
  }

  private async readInstallation(
    input: WorkflowSetupInput,
    inventory: Pick<InstallationPlan, "workflowId" | "workflow" | "read" | "selection" | "releaseStatuses"> & {
      workflowName: string;
      destinations: string;
    },
    preflight: boolean,
  ): Promise<InstallationCheck> {
    const { workflowId, workflow, read, selection, releaseStatuses, workflowName, destinations } = inventory;
    const label = `Workflow "${workflowName}"`;
    const installOnly = (message: string) => ({ kind: "install-only" as const, workflowId, message });
    const blocked = (message: string) => ({ kind: "blocked" as const, workflowId, message });
    if (workflow.taskId)
      return blocked(`${label} has an update pending (release destinations: ${destinations}). Wait for Jira to finish, then check again.`);
    const statuses = objects(read.statuses ?? []);
    const found = releaseTransitions(workflow, statuses, releaseStatuses, true);
    if (!found) return blocked(`${label} has incomplete destination details for ${destinations}. Check its release status mappings in the Jira workflow editor.`);
    const { targets, missing } = found;
    if (missing.length) {
      const names = new Set<string>();
      for (const { statusReference } of objects(workflow.statuses)) {
        const details = statuses.filter((status) => status.statusReference === statusReference);
        if (!details.length || details.some(({ name }) => typeof name !== "string" || name !== details[0].name))
          return blocked(`${label} has incomplete status details for ${destinations}. Check its release status mappings in the Jira workflow editor.`);
        names.add(text(details[0].name).trim().toLowerCase());
      }
      const unresolved = missing.filter((status) => !names.has(status.toLowerCase()));
      if (unresolved.length)
        return blocked(`${label} has no ${unresolved.length === 1 ? "status" : "statuses"} named ${unresolved.map((status) => `"${status}"`).join(", ")}. In Configure, choose release statuses that exist in this workflow. Nothing was changed.`);
      return blocked(`${label}: no transition reaches ${missing.map((status) => `"${status}"`).join(", ")}. Add a transition into each listed status in the Jira workflow editor.`);
    }

    const extension = `ari:cloud:ecosystem::extension/${input.appId}/${input.environmentId}/static/${input.moduleKey}`;
    if (targets.length > 0 && targets.every((transition) => gatePresent(transition, extension)))
      return {
        kind: "installed", workflowId, transitionCount: targets.length,
        message: configuredMessage(targets.length),
      };
    if (workflow.isEditable === false)
      return blocked(`${label} (release destinations: ${destinations}): ${await this.readOnlyGuidance(workflowId, input.projectId, preflight)}`);
    const editabilityMessage = workflow.isEditable !== true
      ? `${label} did not report whether it is editable (release destinations: ${destinations}). Check it in the Jira workflow editor.`
      : undefined;
    if (!preflight && editabilityMessage) return installOnly(editabilityMessage);
    if (workflow.isEditable != null && typeof workflow.isEditable !== "boolean")
      return blocked(`${label} returned invalid editability details for ${destinations}. Retry the workflow check.`);

    const sharedMessage =
      `${label} is shared with another space or Jira could not confirm exclusive use (release destinations: ${destinations}). Ask a Jira administrator to associate a copy used only by this space.`;
    const exclusive = await this.exclusiveProject(workflowId, input.projectId);
    if (exclusive === false) return blocked(sharedMessage);
    const usageMessage = exclusive === undefined
      ? `${label}: Jira could not confirm exclusive use (release destinations: ${destinations}). Check its space associations in Jira.`
      : undefined;
    if (!preflight && usageMessage) return installOnly(usageMessage);

    const version = object(workflow.version);
    text(version.id);
    if (
      !Number.isSafeInteger(version.versionNumber) ||
      Number(version.versionNumber) < 0
    )
      throw new WorkflowResponseError(
        "Jira returned an invalid workflow response: missing workflow version.",
      );
    const query = new URLSearchParams({ workflowId });
    const capabilities = object(
      await this.json(`/rest/api/3/workflows/capabilities?${query}`, "GET"),
    );
    const rule = objects(capabilities.forgeRules === undefined ? [] : capabilities.forgeRules).find(
      (candidate) =>
        candidate.id === extension &&
        candidate.ruleType === "Validator" &&
        candidate.ruleKey === "forge:expression-validator",
    );
    const installOnlyMessage = editabilityMessage ?? usageMessage;
    if (installOnlyMessage) return installOnly(installOnlyMessage);
    if (!rule)
      return installOnly(
        `${label} does not expose this installation's release validator for ${destinations} through Jira's workflow API. In the Jira workflow editor, select each release transition, add this app's release gate validator, and save the workflow.`,
      );
    return {
      kind: "update", workflowId, workflow, read, selection, statuses, releaseStatuses, targets,
      extension, ruleKey: text(rule.ruleKey), sharedMessage,
      message: `${label} is ready for setup. Each configured release status has an incoming transition: ${destinations}.`,
    };
  }

  async preflight(input: WorkflowSetupInput): Promise<WorkflowPreflight> {
    const result = await this.prepareInstall(input, true);
    return { compatible: result.kind !== "blocked", message: result.message };
  }

  async install(
    input: WorkflowSetupInput,
    withWriteLease: (update: () => Promise<WorkflowSetupResult>) => Promise<WorkflowSetupResult> = (update) => update(),
  ): Promise<WorkflowSetupResult> {
    const plan = await this.prepareInstall(input);
    if (plan.kind !== "update") {
      const { workflowId, message } = plan;
      return plan.kind === "installed"
        ? { installed: true, transitionCount: plan.transitionCount, workflowId, message }
        : { installed: false, transitionCount: 0, ...(workflowId ? { workflowId } : {}), message };
    }

    return withWriteLease(() => this.update(input.projectId, plan));
  }

  private async update(projectId: string, plan: InstallationPlan): Promise<WorkflowSetupResult> {
    const { workflowId, workflow, read, selection, statuses, releaseStatuses, targets, extension, ruleKey, sharedMessage } = plan;
    const manual = (message: string): WorkflowSetupResult => ({
      installed: false, transitionCount: 0, workflowId, message,
    });
    const changed = mutableWorkflow(workflow);
    const targetTransitions = new Set(targets);
    changed.transitions = objects(workflow.transitions).map((transition) => {
      if (!targetTransitions.has(transition)) return transition;
      const validators = objects(transition.validators ?? []);
      const present = validators.find(
        (candidate) =>
          candidate.ruleKey === ruleKey &&
          candidate.parameters !== undefined &&
          object(candidate.parameters).key === extension,
      );
      if (present) {
        return {
          ...transition,
          validators: validators.map((candidate) =>
            candidate === present
              ? {
                  ...candidate,
                  parameters: {
                    ...object(candidate.parameters),
                    disabled: "false",
                  },
                }
              : candidate,
          ),
        };
      }
      return {
        ...transition,
        validators: [
          ...validators,
          {
            ruleKey,
            parameters: {
              key: extension,
              config: "{}",
              id: randomUUID(),
              disabled: "false",
              tag: "asfound-release-gate",
            },
          },
        ],
      };
    });
    const statusReferences = new Set(
      objects(workflow.statuses).map((status) => text(status.statusReference)),
    );
    const payload = {
      statuses: statuses
        .filter((status) => statusReferences.has(text(status.statusReference)))
        .map(mutableStatus),
      workflows: [changed],
    };
    if (payload.statuses.length !== statusReferences.size)
      throw new Error(
        "Jira returned an invalid workflow response: incomplete workflow statuses.",
      );
    const validation = object(
      await this.json("/rest/api/3/workflows/update/validation", "POST", {
        payload,
        validationOptions: { levels: ["ERROR", "WARNING"] },
      }),
    );
    if (objects(validation.errors).length > 0)
      throw new Error(
        "Workflow validation returned warnings or errors. Review the workflow in Jira before adding the release gate; nothing was changed.",
      );
    const fresh = object(
      await this.json("/rest/api/3/workflows", "POST", selection),
    );
    const current = objects(fresh.workflows);
    if (
      current.length !== 1 ||
      current[0].taskId ||
      !isDeepStrictEqual(current[0], workflow) ||
      !isDeepStrictEqual(fresh.statuses, read.statuses)
    )
      throw new Error(
        "The workflow changed during release-gate validation. Nothing was changed; reload and retry from its current version.",
      );
    if (!(await this.exclusiveProject(workflowId, projectId)))
      return manual(sharedMessage);
    const updated = object(
      await this.json("/rest/api/3/workflows/update", "POST", payload),
    );
    if (updated.taskId)
      return manual(
        "The release-gate workflow update is pending. Wait for Jira to finish, then check the release gate again.",
      );
    const verified = object(
      await this.json("/rest/api/3/workflows", "POST", selection),
    );
    const after = objects(verified.workflows);
    const verifiedTargets =
      after.length === 1 && after[0].id === workflowId && !after[0].taskId
        ? releaseTransitions(after[0], objects(verified.statuses ?? []), releaseStatuses, true)
        : undefined;
    if (
      !verifiedTargets || verifiedTargets.missing.length ||
      verifiedTargets.targets.length !== targets.length ||
      !verifiedTargets.targets.every((transition) => gatePresent(transition, extension))
    )
      return manual(
        "The workflow update was accepted, but the release gate was not verified. Check it again after Jira finishes, or open the workflow editor; do not assume release is protected.",
      );
    return {
      installed: true,
      transitionCount: targets.length,
      workflowId,
      message: configuredMessage(targets.length),
    };
  }
}
