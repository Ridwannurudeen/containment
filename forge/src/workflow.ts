import { APP_ERROR_CODE, appError, markDeliberate, responseText } from "./app-error.ts";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { JiraError, type JiraTransport } from "./jira.ts";
import { ShapeReader, describeShape, type JsonObject } from "./jira-shapes.ts";
import { isReleaseStatus, releaseStatusesOf } from "./records.ts";

export interface WorkflowSetupInput {
  projectId: string;
  issueTypeId: string;
  releaseStatus: string;
  releaseStatusIds?: string[];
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
  releaseStatusIds?: string[];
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

interface ReleaseTarget {
  transition: JsonObject;
  index: number;
  statusId: string;
}

interface ReleaseCoverage {
  targets: ReleaseTarget[];
  missing: string[];
}

interface InstallationPlan {
  kind: "update";
  workflowId: string;
  workflow: JsonObject;
  read: JsonObject;
  selection: { projectAndIssueTypes: { projectId: string; issueTypeId: string }[] };
  statuses: JsonObject[];
  releaseStatuses: string[];
  targets: ReleaseTarget[];
  extension: string;
  ruleKey: string;
  sharedMessage: string;
  message: string;
}

type InstallationCheck =
  | InstallationPlan
  | { kind: "installed"; workflowId: string; transitionCount: number; message: string; releaseStatusIds?: string[] }
  | { kind: "blocked" | "install-only"; workflowId?: string; message: string };

export interface ReleaseObservation {
  transitionId: string;
  transition: string;
  status: string;
  checkedAt: string;
}

class WorkflowResponseError extends Error {
  constructor(message: string) {
    super(message);
    markDeliberate(this);
  }
}

const WORKFLOW_ACTION =
  "Retry the workflow check or open the workflow editor to review the release gate.";

function fail(path: string, problem: string): never {
  throw new WorkflowResponseError(
    `Jira returned an invalid workflow response: ${path} ${problem}. ${WORKFLOW_ACTION}`,
  );
}

const read = new ShapeReader(fail);

const RULE_KEY = "forge:expression-validator";

const configuredMessage = (count: number) =>
  `Validator configured on all ${count} release transition${count === 1 ? "" : "s"}. A recorded Jira refusal is required to verify workflow protection.`;

/** A status reference: its statusReference when present, else its own id. */
function statusReference(entry: JsonObject, path: string): string {
  if (entry.statusReference !== undefined && entry.statusReference !== null)
    return read.identifier(entry.statusReference, `${path}.statusReference`);
  return read.identifier(entry.id, `${path}.statusReference`);
}

function mutableStatus(status: JsonObject, reference: string, path: string): JsonObject {
  const result: JsonObject = {
    id: read.identifier(status.id, `${path}.id`),
    name: read.text(status.name, `${path}.name`),
    statusCategory: read.text(status.statusCategory, `${path}.statusCategory`),
    statusReference: reference,
  };
  if (status.description !== undefined)
    result.description = read.textOrNull(status.description, `${path}.description`);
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
  result.statuses = read.objects(workflow.statuses, "workflow.statuses").map((status) => {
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
): ReleaseCoverage | undefined {
  const releaseNames = releaseStatuses.map((status) => status.trim().toLowerCase());
  const reached = new Set<string>();
  const references = new Set(
    read.objects(workflow.statuses, "workflow.statuses").map((status, index) =>
      statusReference(status, `workflow.statuses[${index}]`),
    ),
  );
  const statusEntries = statuses.map((status, index) => ({
    status,
    index,
    reference: statusReference(status, `statuses[${index}]`),
  }));
  const targets: ReleaseTarget[] = [];
  const transitions = read.objects(workflow.transitions, "workflow.transitions");
  for (let index = 0; index < transitions.length; index += 1) {
    const transition = transitions[index];
    const path = `workflow.transitions[${index}]`;
    const reference = read.identifier(
      transition.toStatusReference,
      `${path}.toStatusReference`,
    );
    if (!references.has(reference)) return;
    const matches = statusEntries.filter((entry) => entry.reference === reference);
    const [first, ...duplicates] = matches;
    if (!first) return;
    const statusId = read.identifier(first.status.id, `statuses[${first.index}].id`);
    const statusName = read.text(first.status.name, `statuses[${first.index}].name`);
    if (
      duplicates.some(
        (entry) =>
          read.identifier(entry.status.id, `statuses[${entry.index}].id`) !== statusId ||
          read.text(entry.status.name, `statuses[${entry.index}].name`) !== statusName,
      )
    )
      return;
    const name = statusName.trim().toLowerCase();
    if (releaseNames.includes(name)) {
      targets.push({ transition, index, statusId });
      const links = read.optionalObjects(transition.links, `${path}.links`);
      if (
        !requireIncoming ||
        transition.type !== "DIRECTED" ||
        links.some((link, linkIndex) => {
          const from = read.optionalIdentifier(
            link.fromStatusReference,
            `${path}.links[${linkIndex}].fromStatusReference`,
          );
          return from !== undefined && from !== reference && references.has(from);
        })
      )
        reached.add(name);
    }
  }
  return {
    targets,
    missing: releaseStatuses.filter((status) => !reached.has(status.trim().toLowerCase())),
  };
}

function releaseStatusIdsOf(targets: ReleaseTarget[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const { statusId } of targets) {
    if (seen.has(statusId)) continue;
    seen.add(statusId);
    ids.push(statusId);
  }
  return ids;
}

const partialCoverage = (missing: string[]) =>
  `No transition reaches the configured release status${missing.length === 1 ? "" : "es"} ${missing.map((status) => `"${status.trim()}"`).join(", ")}. Every configured release status needs a guarded transition; choose existing statuses and check again.`;

const unresolvedDestinations =
  "Jira returned missing or conflicting destination status details (workflow.transitions[].toStatusReference against statuses[].statusReference). Open the workflow editor to verify every release transition, then retry.";

function gatePresent(transition: JsonObject, extension: string, path: string): boolean {
  return read
    .optionalObjects(transition.validators, `${path}.validators`)
    .some((rule, index) => {
      const parameters =
        read.optionalObject(rule.parameters, `${path}.validators[${index}].parameters`) ?? {};
      return (
        rule.ruleKey === RULE_KEY &&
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
    throw appError(APP_ERROR_CODE, "Invalid release-gate workflow configuration.");
}

export class WorkflowSetup {
  constructor(private readonly request: JiraTransport) {}

  async inspect(input: WorkflowSetupInput): Promise<WorkflowSetupResult> {
    validateInput(input);
    const inventory = read.object(
      await this.json("/rest/api/3/workflows", "POST", {
        projectAndIssueTypes: [
          { projectId: input.projectId, issueTypeId: input.issueTypeId },
        ],
      }),
      "inventory",
    );
    const workflows = read.objects(inventory.workflows, "inventory.workflows");
    if (workflows.length !== 1)
      return {
        installed: false,
        transitionCount: 0,
        message:
          "The configured work-item type does not identify one workflow. Open its workflow editor and verify the release gate manually.",
      };
    const workflow = workflows[0];
    const workflowId = read.identifier(workflow.id, "workflow.id");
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
      read.optionalObjects(inventory.statuses, "statuses"),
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
      targets.every((target) =>
        gatePresent(target.transition, extension, `workflow.transitions[${target.index}]`),
      );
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
    const version = read.optionalObject(workflow.version, "workflow.version");
    const versionId =
      version === undefined
        ? undefined
        : read.optionalIdentifier(version.id, "workflow.version.id");
    const versionNumber = version?.versionNumber;
    const transitions = targets
      .map((target) => ({
        id: read.identifier(
          target.transition.id,
          `workflow.transitions[${target.index}].id`,
        ),
        statusId: target.statusId,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (
      versionId === undefined ||
      !Number.isSafeInteger(versionNumber) ||
      Number(versionNumber) < 0 ||
      new Set(transitions.map(({ id }) => id)).size !== transitions.length
    )
      return {
        ...result,
        message: `${configuredMessage(targets.length)} Jira did not return a unique, versioned transition inventory (workflow.version.id, workflow.version.versionNumber, workflow.transitions[].id) for a proof check.`,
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
          extension, workflowId, versionId, Number(versionNumber), transitions,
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
      const item = read.object(
        await this.json(
          `/rest/api/3/issue/${issueSegment}?fields=project,issuetype,status`, "GET",
        ),
        "issue",
      );
      const fields = read.object(item.fields, "issue.fields");
      const project = read.object(fields.project, "issue.fields.project");
      const issuetype = read.object(fields.issuetype, "issue.fields.issuetype");
      if (
        read.identifier(item.id, "issue.id") !== lotIssueId ||
        read.identifier(project.id, "issue.fields.project.id") !== input.projectId ||
        read.identifier(issuetype.id, "issue.fields.issuetype.id") !== input.issueTypeId
      )
        throw appError(APP_ERROR_CODE, "The fictional lot no longer uses the configured space and work-item type.");
      const status = read.object(fields.status, "issue.fields.status");
      return {
        id: read.identifier(status.id, "issue.fields.status.id"),
        name: read.text(status.name, "issue.fields.status.name"),
      };
    };
    const before = await readStatus();
    if (isReleaseStatus(input, before.name, before.id))
      return "The fictional lot is already in the release status. Put it back on hold before checking protection.";
    const available = read.object(
      await this.json(`/rest/api/3/issue/${issueSegment}/transitions`, "GET"),
      "transitions",
    );
    const offered = read
      .objects(available.transitions, "transitions.transitions")
      .map((candidate, index) => {
        const path = `transitions.transitions[${index}]`;
        const id = read.identifier(candidate.id, `${path}.id`);
        const name = read.text(candidate.name, `${path}.name`);
        const to = read.object(candidate.to, `${path}.to`);
        return {
          id,
          name,
          statusId: read.identifier(to.id, `${path}.to.id`),
        };
      });
    const transition = offered.find(({ id, statusId }) =>
      coverage.transitions.some((entry) => entry.id === id && entry.statusId === statusId),
    );
    if (!transition)
      return "Jira offers no covered release transition from the fictional lot's current status. Check the workflow and your transition permission.";
    const expectedRefusal = await beforePost({
      id: transition.id,
      name: transition.name,
      statusId: transition.statusId,
    });
    const response = await this.request(`/rest/api/3/issue/${issueSegment}/transitions`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ transition: { id: transition.id } }),
    });
    if (response.status === 408 || response.status >= 500)
      throw appError(APP_ERROR_CODE, "Jira did not acknowledge whether the release transition ran.");
    const after = await readStatus();
    if (after.id !== before.id || after.name !== before.name)
      return "The fictional lot's status changed. Inspect the work item's history and repair the release workflow before retrying.";
    if (response.ok)
      return "Jira accepted the fictional release transition. Inspect the work item's history and repair the release workflow before retrying.";
    if (response.status !== 400)
      return `Jira returned HTTP ${response.status}. The status is unchanged, but Jira did not confirm a Containment validator refusal.`;
    const content = await responseText(response);
    let failure: JsonObject;
    try {
      const parsed: unknown = JSON.parse(content);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return "The status is unchanged, but Jira did not return a readable validator refusal.";
      failure = parsed as JsonObject;
    } catch {
      return "The status is unchanged, but Jira did not return a readable validator refusal.";
    }
    if (!Array.isArray(failure.errorMessages) || !failure.errorMessages.includes(expectedRefusal))
      return "The status is unchanged, but Jira did not confirm a Containment validator refusal.";
    return {
      transitionId: transition.id,
      transition: transition.name,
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
    return JSON.parse(await responseText(response)) as unknown;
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
      const page = read.object(
        await this.json(
          `/rest/api/3/workflow/${encodeURIComponent(workflowId)}/projectUsages?${query}`,
          "GET",
        ),
        "projectUsages",
      );
      const returnedId = read.optionalIdentifier(
        page.workflowId,
        "projectUsages.workflowId",
      );
      if (returnedId !== workflowId)
        throw new WorkflowResponseError(
          "Jira returned an invalid workflow usage response: the workflow identity changed (projectUsages.workflowId). Retry the workflow check or open the workflow editor to review the release gate.",
        );
      const usage = read.object(page.projects, "projectUsages.projects");
      const values = read.objects(usage.values, "projectUsages.projects.values");
      values.forEach((project, index) => {
        projects.add(
          read.identifier(project.id, `projectUsages.projects.values[${index}].id`),
        );
      });
      const next = usage.nextPageToken;
      if (next === undefined || next === null) break;
      if (typeof next !== "string")
        fail("projectUsages.nextPageToken", describeShape(next));
      if (next.length === 0) break;
      if (values.length === 0 || tokens.has(next))
        throw new WorkflowResponseError(
          "Jira returned an incomplete or repeated workflow usage page (projectUsages.projects.nextPageToken). Nothing was changed.",
        );
      tokens.add(next);
      nextPageToken = next;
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
      const inventory = read.object(
        await this.json("/rest/api/3/workflows", "POST", selection),
        "inventory",
      );
      const workflows = read.objects(inventory.workflows, "inventory.workflows");
      if (workflows.length !== 1)
        return {
          kind: "blocked",
          message: `Jira did not identify one workflow for work-item type ${input.issueTypeId} in space ${input.projectId} (release destinations: ${destinations}). Check the workflow assigned to that work-item type in Jira.`,
        };
      const workflow = workflows[0];
      workflowId = read.identifier(workflow.id, "workflow.id");
      workflowName = typeof workflow.name === "string" && workflow.name ? workflow.name : workflowId;
      return await this.readInstallation(input, {
        workflowId, workflow, read: inventory, selection, releaseStatuses, workflowName, destinations,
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
        error instanceof WorkflowResponseError
          ? ` ${error.message.replace(` ${WORKFLOW_ACTION}`, "")}`
          : "";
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
    const { workflowId, workflow, read: inventoryRead, selection, releaseStatuses, workflowName, destinations } = inventory;
    const label = `Workflow "${workflowName}"`;
    const installOnly = (message: string) => ({ kind: "install-only" as const, workflowId, message });
    const blocked = (message: string) => ({ kind: "blocked" as const, workflowId, message });
    if (workflow.taskId)
      return blocked(`${label} has an update pending (release destinations: ${destinations}). Wait for Jira to finish, then check again.`);
    const statuses = read.optionalObjects(inventoryRead.statuses, "statuses");
    const found = releaseTransitions(workflow, statuses, releaseStatuses, true);
    if (!found) return blocked(`${label} has incomplete destination details for ${destinations}. Check its release status mappings in the Jira workflow editor (workflow.transitions[].toStatusReference against statuses[].statusReference).`);
    const { targets, missing } = found;
    if (missing.length) {
      const names = new Set<string>();
      const listed: { name: string; done: boolean }[] = [];
      const seenNames = new Set<string>();
      const workflowStatuses = read.objects(workflow.statuses, "workflow.statuses");
      for (let index = 0; index < workflowStatuses.length; index += 1) {
        const reference = statusReference(workflowStatuses[index], `workflow.statuses[${index}]`);
        const details = statuses.filter((status, statusIndex) =>
          statusReference(status, `statuses[${statusIndex}]`) === reference);
        if (
          !details.length ||
          details.some(({ name }) => typeof name !== "string" || name !== (details[0].name as string))
        )
          return blocked(`${label} has incomplete status details for ${destinations}. Check its release status mappings in the Jira workflow editor (statuses.name for workflow.statuses[${index}].statusReference).`);
        const statusName = read.text(details[0].name, `statuses.name`);
        names.add(statusName.trim().toLowerCase());
        if (!seenNames.has(statusName)) {
          seenNames.add(statusName);
          listed.push({
            name: statusName,
            done: typeof details[0].statusCategory === "string" &&
              details[0].statusCategory.trim().toLowerCase() === "done",
          });
        }
      }
      const unresolved = missing.filter((status) => !names.has(status.toLowerCase()));
      if (unresolved.length) {
        const ordered = [...listed.filter((entry) => entry.done), ...listed.filter((entry) => !entry.done)];
        const shown = ordered.slice(0, 8);
        const more = ordered.length - shown.length;
        const statusList = shown.length
          ? ` Statuses in this workflow (Done-category first): ${shown.map(({ name }) => `"${name}"`).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`
          : "";
        return blocked(`${label} has no ${unresolved.length === 1 ? "status" : "statuses"} named ${unresolved.map((status) => `"${status}"`).join(", ")}.${statusList} In Configure, choose release statuses that exist in this workflow. Nothing was changed.`);
      }
      return blocked(`${label}: no transition reaches ${missing.map((status) => `"${status}"`).join(", ")}. Add a transition into each listed status in the Jira workflow editor.`);
    }

    const extension = `ari:cloud:ecosystem::extension/${input.appId}/${input.environmentId}/static/${input.moduleKey}`;
    if (
      targets.length > 0 &&
      targets.every((target) =>
        gatePresent(target.transition, extension, `workflow.transitions[${target.index}]`),
      )
    )
      return {
        kind: "installed", workflowId, transitionCount: targets.length,
        message: configuredMessage(targets.length),
        releaseStatusIds: releaseStatusIdsOf(targets),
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

    const version = read.object(workflow.version, "workflow.version");
    read.identifier(version.id, "workflow.version.id");
    read.nonNegativeInteger(version.versionNumber, "workflow.version.versionNumber");
    const query = new URLSearchParams({ workflowId });
    const capabilities = read.object(
      await this.json(`/rest/api/3/workflows/capabilities?${query}`, "GET"),
      "capabilities",
    );
    const rule = read
      .optionalObjects(capabilities.forgeRules, "capabilities.forgeRules")
      .find(
        (candidate) =>
          candidate.id === extension &&
          candidate.ruleType === "Validator" &&
          candidate.ruleKey === RULE_KEY,
      );
    const installOnlyMessage = editabilityMessage ?? usageMessage;
    if (installOnlyMessage) return installOnly(installOnlyMessage);
    if (!rule)
      return installOnly(
        `${label} does not expose this installation's release validator for ${destinations} through Jira's workflow API. In the Jira workflow editor, select each release transition, add this app's release gate validator, and save the workflow.`,
      );
    return {
      kind: "update", workflowId, workflow, read: inventoryRead, selection, statuses, releaseStatuses, targets,
      extension, ruleKey: RULE_KEY, sharedMessage,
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
        ? {
            installed: true, transitionCount: plan.transitionCount, workflowId, message,
            releaseStatusIds: plan.releaseStatusIds,
          }
        : { installed: false, transitionCount: 0, ...(workflowId ? { workflowId } : {}), message };
    }

    return withWriteLease(() => this.update(input.projectId, plan));
  }

  private async update(projectId: string, plan: InstallationPlan): Promise<WorkflowSetupResult> {
    const { workflowId, workflow, read: inventoryRead, selection, statuses, releaseStatuses, targets, extension, ruleKey, sharedMessage } = plan;
    const manual = (message: string): WorkflowSetupResult => ({
      installed: false, transitionCount: 0, workflowId, message,
    });
    const changed = mutableWorkflow(workflow);
    const targetTransitions = new Set(targets.map(({ transition }) => transition));
    changed.transitions = read
      .objects(workflow.transitions, "workflow.transitions")
      .map((transition, index) => {
        if (!targetTransitions.has(transition)) return transition;
        const path = `workflow.transitions[${index}]`;
        const validators = read.optionalObjects(transition.validators, `${path}.validators`);
        const presentIndex = validators.findIndex(
          (candidate, validatorIndex) =>
            candidate.ruleKey === ruleKey &&
            candidate.parameters != null &&
            read.object(candidate.parameters, `${path}.validators[${validatorIndex}].parameters`).key === extension,
        );
        if (presentIndex >= 0) {
          return {
            ...transition,
            validators: validators.map((candidate, validatorIndex) =>
              validatorIndex === presentIndex
                ? {
                    ...candidate,
                    parameters: {
                      ...read.object(candidate.parameters, `${path}.validators[${validatorIndex}].parameters`),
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
      read.objects(workflow.statuses, "workflow.statuses").map((status, index) =>
        statusReference(status, `workflow.statuses[${index}]`)),
    );
    const payloadStatuses: JsonObject[] = [];
    statuses.forEach((status, index) => {
      const path = `statuses[${index}]`;
      const reference = statusReference(status, path);
      if (!statusReferences.has(reference)) return;
      payloadStatuses.push(mutableStatus(status, reference, path));
    });
    const payload = {
      statuses: payloadStatuses,
      workflows: [changed],
    };
    if (payload.statuses.length !== statusReferences.size)
      throw new WorkflowResponseError(
        "Jira returned an invalid workflow response: statuses did not resolve every workflow.statuses[].statusReference. Retry the workflow check or open the workflow editor to review the release gate.",
      );
    const validation = read.object(
      await this.json("/rest/api/3/workflows/update/validation", "POST", {
        payload,
        validationOptions: { levels: ["ERROR", "WARNING"] },
      }),
      "validation",
    );
    if (read.objects(validation.errors, "validation.errors").length > 0)
      throw appError(APP_ERROR_CODE,
        "Workflow validation returned warnings or errors. Review the workflow in Jira before adding the release gate; nothing was changed.",
      );
    const fresh = read.object(
      await this.json("/rest/api/3/workflows", "POST", selection),
      "inventory",
    );
    const current = read.objects(fresh.workflows, "inventory.workflows");
    if (
      current.length !== 1 ||
      current[0].taskId ||
      !isDeepStrictEqual(current[0], workflow) ||
      !isDeepStrictEqual(fresh.statuses, inventoryRead.statuses)
    )
      throw appError(APP_ERROR_CODE,
        "The workflow changed during release-gate validation. Nothing was changed; reload and retry from its current version.",
      );
    if (!(await this.exclusiveProject(workflowId, projectId)))
      return manual(sharedMessage);
    const updated = read.object(
      await this.json("/rest/api/3/workflows/update", "POST", payload),
      "update",
    );
    if (updated.taskId)
      return manual(
        "The release-gate workflow update is pending. Wait for Jira to finish, then check the release gate again.",
      );
    const verified = read.object(
      await this.json("/rest/api/3/workflows", "POST", selection),
      "inventory",
    );
    const after = read.objects(verified.workflows, "inventory.workflows");
    const verifiedId =
      after.length === 1
        ? read.optionalIdentifier(after[0].id, "inventory.workflows[0].id")
        : undefined;
    const verifiedTargets =
      verifiedId === workflowId && after.length === 1 && !after[0].taskId
        ? releaseTransitions(
            after[0],
            read.optionalObjects(verified.statuses, "statuses"),
            releaseStatuses,
            true,
          )
        : undefined;
    if (
      !verifiedTargets || verifiedTargets.missing.length ||
      verifiedTargets.targets.length !== targets.length ||
      !verifiedTargets.targets.every((target) =>
        gatePresent(target.transition, extension, `workflow.transitions[${target.index}]`),
      )
    )
      return manual(
        "The workflow update was accepted, but the release gate was not verified. Check it again after Jira finishes, or open the workflow editor; do not assume release is protected.",
      );
    return {
      installed: true,
      transitionCount: targets.length,
      workflowId,
      releaseStatusIds: releaseStatusIdsOf(targets),
      message: configuredMessage(targets.length),
    };
  }
}
